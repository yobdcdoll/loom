/**
 * Append-only JSONL event log (envelope v=1; shell vocabulary in run-state.js).
 *
 * Each event is one JSON object per line with exactly these top-level fields:
 *   { v: 1, seq, ts, runId, type, payload }
 * (ADR v3 §3: same envelope for both the retired v0 logs and the shell vocabulary;
 * replay.js decides by the run.queued payload / event names.)
 *
 * Invariants enforced here:
 *   - v is the event schema version (currently 1).
 *   - seq starts at 1 and increases by exactly 1 per event.
 *   - Every event is validated against the run state machine before it is written.
 *   - Once a terminal event is written, no further event is accepted.
 *   - A non-empty existing log file is never silently appended to by a fresh
 *     EventLog instance (single-writer guard; the runner also creates the run
 *     directory exclusively).
 *   - readEvents tolerates a torn LAST line without a trailing newline
 *     (crash tail): it drops the partial line and sets `truncatedTail = true`
 *     on the returned array. Bad lines anywhere else are still errors.
 */

import fs from 'node:fs';
import { nextState } from './run-state.js';

export const EVENT_SCHEMA_VERSION = 1;

export class EventLog {
  constructor({ runId, filePath = null, clock = () => Date.now(), onEvent = null, events = [] } = {}) {
    if (typeof runId !== 'string' || runId === '') {
      throw new TypeError('EventLog requires a non-empty runId');
    }
    this.runId = runId;
    this.filePath = filePath;
    this.clock = clock;
    this.onEvent = onEvent;
    this.events = [];
    this.state = null;
    this.lastSeq = 0;

    if (filePath && events.length === 0 && fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
      throw new Error(
        `event log already exists and is not empty (single writer only; refusing to open): ${filePath}`,
      );
    }
    for (const event of events) {
      this._adopt(event);
    }
  }

  _adopt(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new TypeError('invalid event: expected an object');
    }
    if (event.v !== undefined && event.v !== EVENT_SCHEMA_VERSION) {
      throw new Error(`unsupported event schema version v=${event.v} at seq ${event.seq}`);
    }
    if (event.seq !== this.lastSeq + 1) {
      throw new Error(`non-monotonic seq in event log: expected ${this.lastSeq + 1}, got ${event.seq}`);
    }
    if (event.runId !== this.runId) {
      throw new Error(`runId mismatch in event log at seq ${event.seq}: expected ${this.runId}, got ${event.runId}`);
    }
    const next = nextState(this.state, event.type);
    this.events.push(event);
    this.lastSeq = event.seq;
    this.state = next;
  }

  /**
   * Append a new event. Throws before writing if the payload is invalid or the
   * event would violate the state machine.
   */
  append(type, payload = {}) {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError('event payload must be a plain object');
    }
    const next = nextState(this.state, type);
    const event = {
      v: EVENT_SCHEMA_VERSION,
      seq: this.lastSeq + 1,
      ts: new Date(this.clock()).toISOString(),
      runId: this.runId,
      type,
      payload,
    };
    // JSON.stringify validates serializability (throws on circular structures / BigInt).
    const line = JSON.stringify(event);
    if (this.filePath) {
      fs.appendFileSync(this.filePath, `${line}\n`, 'utf8');
    }
    this.events.push(event);
    this.lastSeq = event.seq;
    this.state = next;
    if (this.onEvent) {
      try {
        this.onEvent(event);
      } catch {
        // A subscriber error must never corrupt or block the event log.
      }
    }
    return event;
  }
}

/**
 * Read an events.jsonl file.
 *
 * - Blank lines are ignored.
 * - A malformed line in the middle of the file (or a malformed complete line
 *   terminated by a newline) throws.
 * - A malformed LAST line with no trailing newline is treated as a torn crash
 *   tail: it is dropped and the returned array gets `.truncatedTail = true`
 *   (non-enumerable, so `deepEqual` against a plain array of events still works).
 * - `.truncatedTail` is always present (`false` when the file is clean).
 */
export function readEvents(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  if (text === '') {
    const empty = [];
    defineTruncatedTail(empty, false);
    return empty;
  }

  const terminatedByNewline = /\r?\n$/.test(text);
  const lines = text.split(/\r?\n/);
  // When the file ends with a newline, the final split element is ''.
  if (terminatedByNewline) lines.pop();

  const events = [];
  let truncatedTail = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    try {
      events.push(JSON.parse(line));
    } catch (err) {
      const isLastLine = i === lines.length - 1;
      if (isLastLine && !terminatedByNewline) {
        // Torn tail from a crash mid-write: drop it and flag.
        truncatedTail = true;
        break;
      }
      throw new Error(`${filePath}:${i + 1}: invalid JSON event line (${err.message})`);
    }
  }

  defineTruncatedTail(events, truncatedTail);
  return events;
}

function defineTruncatedTail(events, value) {
  Object.defineProperty(events, 'truncatedTail', {
    value: value === true,
    enumerable: false,
    configurable: true,
  });
}
