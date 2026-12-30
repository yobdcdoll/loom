/**
 * Event transport — decouples the core loop/event log from how events leave
 * the process (CLI stdout now; desktop IPC / SSE / WebSocket in D4+).
 *
 * Contract (thin):
 *   transport.publish(event)  — called synchronously for every appended event, in seq order
 *   transport.close?()        — optional cleanup
 *
 * The event log on disk is the source of truth; a transport is only a live
 * projection of it and must not throw back into the core (EventLog guards this).
 */

export function createCallbackTransport(publish) {
  if (typeof publish !== 'function') throw new TypeError('createCallbackTransport requires a function');
  return {
    name: 'callback',
    publish(event) {
      publish(event);
    },
  };
}

/**
 * Newline-delimited JSON over any writable stream (stdio pipe, socket, file).
 * One event object per line: {"seq":..,"ts":..,"runId":..,"type":..,"payload":..}
 */
export function createNdjsonStreamTransport({ stream, summary = null } = {}) {
  if (!stream || typeof stream.write !== 'function') {
    throw new TypeError('createNdjsonStreamTransport requires a writable stream');
  }
  let closed = false;
  return {
    name: 'ndjson-stdio',
    publish(event) {
      if (closed) return;
      stream.write(`${JSON.stringify(event)}\n`);
    },
    finish(runSummary) {
      if (closed) return;
      closed = true;
      // Stream terminator: distinguishes the final summary from event lines.
      stream.write(`${JSON.stringify({ stream: 'summary', summary: runSummary })}\n`);
    },
    close() {
      closed = true;
    },
  };
}

/**
 * Server-Sent Events framing (used by the local Web UI in src/web/server.js).
 * Same event projection: one `data:` frame per event, with `id: <seq>` so the
 * browser EventSource can resume via Last-Event-ID; the final summary is a
 * named `summary` frame after which the stream ends.
 */
export function formatSseEvent(event) {
  return `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function formatSseSummary(summary) {
  return `event: summary\ndata: ${JSON.stringify(summary)}\n\n`;
}

export const SSE_HEADERS = Object.freeze({
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  connection: 'keep-alive',
  'x-accel-buffering': 'no',
});
