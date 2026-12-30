/**
 * Event payload output caps (ADR v2/v3 §2.6) — persistence-layer defense in depth.
 *
 * The adapter parser already caps its own output, but the runner applies these
 * caps again before appending any event so a misbehaving/future adapter cannot
 * bloat events.jsonl or the SSE stream:
 *   - command / tool_result / raw outputs and generic text fields:
 *     keep head 8 KiB + tail 2 KiB (UTF-8 bytes) and mark
 *     `detail.truncated = { omittedBytes }` (merged if already present)
 *   - summary / finalText: at most 16 KiB (UTF-8 bytes)
 *   - stderr lines: at most 2 KiB (UTF-8 bytes)
 * Truncation never splits a multi-byte UTF-8 code point.
 */

export const EVENT_CAPS = Object.freeze({
  outputHeadBytes: 8192,
  outputTailBytes: 2048,
  summaryMaxBytes: 16384,
  stderrLineMaxBytes: 2048,
});

function utf8Head(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end);
}

function utf8Tail(buf, maxBytes) {
  if (buf.length <= maxBytes) return buf;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
  return buf.subarray(start);
}

/** Head 8 KiB + tail 2 KiB by UTF-8 bytes. Returns { text, omittedBytes }. */
export function capOutputText(text) {
  const s = String(text ?? '');
  const buf = Buffer.from(s, 'utf8');
  const limit = EVENT_CAPS.outputHeadBytes + EVENT_CAPS.outputTailBytes;
  if (buf.length <= limit) return { text: s, omittedBytes: 0 };
  const head = utf8Head(buf, EVENT_CAPS.outputHeadBytes);
  const tail = utf8Tail(buf, EVENT_CAPS.outputTailBytes);
  return {
    text: Buffer.concat([head, tail]).toString('utf8'),
    omittedBytes: buf.length - (head.length + tail.length),
  };
}

/** Cap a text field to `maxBytes` from the head (UTF-8 safe). */
export function capHeadText(text, maxBytes = EVENT_CAPS.summaryMaxBytes) {
  const s = String(text ?? '');
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= maxBytes) return { text: s, omittedBytes: 0 };
  const head = utf8Head(buf, maxBytes);
  return { text: head.toString('utf8'), omittedBytes: buf.length - head.length };
}

/** Cap a single stderr line to 2 KiB (UTF-8 bytes). */
export function capStderrLine(text) {
  return capHeadText(text, EVENT_CAPS.stderrLineMaxBytes);
}

function mergeTruncated(detail, omittedBytes) {
  if (!(omittedBytes > 0)) return;
  const existing = detail.truncated;
  if (existing && typeof existing === 'object' && Number.isFinite(existing.omittedBytes)) {
    detail.truncated = { ...existing, omittedBytes: existing.omittedBytes + omittedBytes };
  } else {
    detail.truncated = { omittedBytes };
  }
}

/**
 * Return a capped deep copy of an event payload. Never mutates the input.
 * Recognized shapes:
 *   - agent.activity: { kind, summary, detail? }
 *   - run.finished:   { finalText, exitCode }
 *   - any payload carrying top-level strings in known fields
 */
export function capEventPayload(type, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  let out;
  try {
    out = structuredClone(payload);
  } catch {
    out = { ...payload };
  }
  let omitted = 0;

  if (type === 'user.message') {
    if (typeof out.text === 'string') {
      const capped = capHeadText(out.text, EVENT_CAPS.summaryMaxBytes);
      out.text = capped.text;
      if (capped.omittedBytes > 0) out.truncated = { omittedBytes: capped.omittedBytes };
    }
    return out;
  }

  if (type === 'agent.activity' || (typeof out.kind === 'string' && (typeof out.summary === 'string' || out.detail))) {
    if (typeof out.summary === 'string') {
      const capped = capHeadText(out.summary, EVENT_CAPS.summaryMaxBytes);
      out.summary = capped.text;
      omitted += capped.omittedBytes;
    }
    if (out.detail && typeof out.detail === 'object' && !Array.isArray(out.detail)) {
      const detail = out.detail;
      for (const key of ['text', 'output', 'outputSummary']) {
        if (typeof detail[key] === 'string') {
          const capped = capOutputText(detail[key]);
          detail[key] = capped.text;
          omitted += capped.omittedBytes;
        }
      }
      for (const key of ['finalText', 'command', 'inputSummary', 'description']) {
        if (typeof detail[key] === 'string') {
          const capped = capHeadText(detail[key], EVENT_CAPS.summaryMaxBytes);
          detail[key] = capped.text;
          omitted += capped.omittedBytes;
        }
      }
      mergeTruncated(detail, omitted);
    } else if (omitted > 0) {
      out.detail = { truncated: { omittedBytes: omitted } };
    }
  } else if (typeof out.finalText === 'string') {
    const capped = capHeadText(out.finalText, EVENT_CAPS.summaryMaxBytes);
    out.finalText = capped.text;
    if (capped.omittedBytes > 0) {
      const existing = out.truncated && typeof out.truncated === 'object' ? out.truncated.omittedBytes ?? 0 : 0;
      out.truncated = { omittedBytes: existing + capped.omittedBytes };
    }
  }
  return out;
}
