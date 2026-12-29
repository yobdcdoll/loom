/**
 * Append-only JSONL event log.
 *
 * Each event is one JSON object per line with exactly these fields:
 *   { seq, ts, runId, type, payload }
 *
 * Invariants enforced here:
 *   - seq starts at 1 and increases by exactly 1 per event.
 *   - Every event is validated against the run state machine before it is written.
 *   - Once a terminal event is written, no further event is accepted.
 *   - Lines are written synchronously with appendFileSync, so the file order is
 *     the seq order.
 */

import fs from 'node:fs';
import { nextState } from './run-state.js';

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
    for (const event of events) {
      this._adopt(event);
    }
  }

  _adopt(event) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new TypeError('invalid event: expected an object');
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
 * Read an events.jsonl file strictly: blank lines are ignored, any malformed
 * JSON line throws (no silent truncation recovery in this spike).
 */
export function readEvents(filePath) {
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  const events = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    try {
      events.push(JSON.parse(line));
    } catch (err) {
      throw new Error(`${filePath}:${i + 1}: invalid JSON event line (${err.message})`);
    }
  }
  return events;
}
