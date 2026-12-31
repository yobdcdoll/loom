# Transcript export / preview (issue #8 slice 2)

Status: implemented in slice 2 (English default UI). Source: `src/transcript.js`,
HTTP route in `src/web/server.js`, dialog in `src/web/public/index.html` /
`app.js` / `styles.css`. Tests: `test/transcript.test.js`,
`test/transcript-web.test.js`, `test/ui-static.test.js`. Evidence:
`experiments/shell/transcript-export/` and `experiments/shell/transcript-fix/`
(QA F2-01/F2-03/F2-05 fixes, linear redaction + budget-first performance).

This feature exports **one session's recorded events** — every turn (run) in
order, including appended user messages, agent messages, thinking, tool calls
and results, commands, file edits, subagent activity, status/usage, workspace
changes and outside-change facts — as normalized JSONL, a self-contained HTML
preview, or a nested JSON object.

## 1. What the transcript is — and is not

The transcript is the **recorded session**, not the model's full context.
System prompt, injected skills / MCP / tool definitions, compaction summaries
and hidden reasoning the agent did not emit are not exposed by the agent CLIs
and are **not** in the transcript. The exact note is printed in the HTML
header, the HTML footer, the `meta`/`session` JSONL records, the export dialog
and `docs/visibility.md` §6:

> Recorded session events only. This is not the model's full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.

Other explicit limits:

- **Native agent logs are NOT available in v0** (design D13): raw Claude Code /
  Codex session log files are not located or attached. `meta.includesNativeLogs`
  is always `false`, `meta.nativeLogs` lists nothing, and the export dialog shows
  the option disabled with the exact D13 sentence:
  `Native logs aren't available for this agent yet.` The explanation adds:
  `LOOM does not locate or attach raw Claude Code / Codex session log files; the transcript contains recorded session events only.`
  The same D13 sentence is used in the exported session record's
  `nativeLogs.note`, the HTML footer note, and the `native=1` API error.
- Full patch text (`workspace.patch`) and artifact outputs (`runs/<runId>/artifacts/*`)
  are **never read or embedded**; only the relative artifact name and sha256 are
  referenced (per-turn changed-files summary + the separate `Export patch` flow
  cover the full patch). `turn.actions` summarizes `actions.jsonl`.
- Context usage numbers are reported as-is: cumulative tokens are the sum of
  reported usage across turns; the context estimate is
  `≈ <n> tokens in context (estimate)` from the last request's reported input
  tokens. There is no percentage, denominator or progress bar.
- The export is read-only: it only reads `sessions.json`, `projects.json` (via
  the server for the project name), `runs/<runId>/events.jsonl`, `meta.json`,
  `actions.jsonl`; it never writes or modifies any file and never calls an agent.

## 2. HTTP API

`GET /api/sessions/:id/transcript?format=jsonl|html|json&redact=1|0&maxBytes=N&native=0`

| Parameter | Values | Default | Notes |
| --- | --- | --- | --- |
| `format` | `jsonl` · `html` · `json` | `jsonl` | Anything else → `400 { code: "INVALID_FORMAT" }`. |
| `redact` | `1` · `0` | `1` (ON) | Best-effort secret masking. Anything else → `400 { code: "INVALID_REDACT" }`. |
| `maxBytes` | integer `1024 … 20971520` | `20971520` (20 MiB) | Caps the JSONL record byte budget (diagnostic / tests). Invalid → `400 { code: "INVALID_MAX_BYTES" }`. |
| `native` | `0` only | `0` | `native=1` → `400 { code: "NATIVE_LOGS_UNAVAILABLE" }`; any other value → `400 { code: "INVALID_NATIVE" }`. |

Responses:

| Format | `Content-Type` | `Content-Disposition` |
| --- | --- | --- |
| `jsonl` | `application/x-ndjson; charset=utf-8` | `attachment; filename="loom-<sessionId>-transcript.jsonl"` |
| `html` | `text/html; charset=utf-8` | `inline; filename="loom-<sessionId>-transcript.html"` |
| `json` | `application/json; charset=utf-8` | `inline; filename="loom-<sessionId>-transcript.json"` |

All formats also send:

- `Cache-Control: no-store`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`
- `X-Loom-Transcript-Spec: loom-transcript/1`
- `X-Loom-Transcript-Redaction: best-effort | none`
- `X-Loom-Transcript-Truncated: 1 | 0`

HTML responses additionally send
`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`
and the HTML document itself carries the same CSP `<meta>` plus no script tags,
no external resources and no event-handler attributes.

Errors use the server's existing JSON error shape `{ "error": "...", ...extra }`:

| Status | `code` | When |
| --- | --- | --- |
| 400 | `INVALID_SESSION_ID` / `invalid session id` | Session id does not match `ses_[A-Za-z0-9_-]+` (existing `assertSessionId` → `{ error: "invalid session id" }`). |
| 400 | `INVALID_FORMAT`, `INVALID_REDACT`, `INVALID_NATIVE`, `NATIVE_LOGS_UNAVAILABLE`, `INVALID_MAX_BYTES` | Invalid query parameter. |
| 404 | `SESSION_NOT_FOUND` | The session does not exist in this server's data directory. |
| 405 | — | Non-GET method. |
| 500 | `SESSION_STORE_CORRUPT` etc. | Sessions store cannot be read. |

Security boundary (same spirit as D9): the route only serves the single
session addressed by `:id` and only reads the run ids stored in that session's
`sessions.json` record (`runs[]`); run ids are never taken from the query
string. The server binds `127.0.0.1` only. Content is HTML-escaped for HTML
output; JSON output escapes nothing but is served as `application/json`.
A running session's turn is labeled `running` using the server's in-memory
active-run registry; a missing/unreadable `events.jsonl` becomes a `missing`
turn (with `error.code = "RUN_EVENTS_MISSING"`) instead of failing the whole
export.

## 3. Normalized JSONL schema (`loom-transcript/1`)

UTF-8, one standalone JSON object per line, trailing newline. Record order:

1. `meta` record
2. `session` record
3. for each turn in session order: one `turn` record followed by its `event`
   records in original `seq` order (no event is dropped; unknown event types
   are preserved with a truncated raw payload).

Every record has `kind` (`meta` | `session` | `turn` | `event`) and
`schemaVersion: 1`.

### 3.1 `meta` record

| Field | Type | Description |
| --- | --- | --- |
| `kind` | `"meta"` | Record type. |
| `schemaVersion` | `1` | Schema version. |
| `spec` | `"loom-transcript/1"` | Format identifier. |
| `exportedAt` | ISO-8601 string | Export time. |
| `redaction` | `"best-effort"` \| `"none"` | Whether heuristic redaction was applied. |
| `redactions` | integer | Number of replacements made (0 when `redaction: "none"`). |
| `includesNativeLogs` | `false` | Always false in v0 (D13). |
| `note` | string | The "not the model's full context" statement. |
| `warning` | string | Sensitive-content warning. |
| `truncated` | boolean | `true` when the 20 MiB record budget stopped the export. |
| `truncation` | `null` \| object | When truncated: `{ limitBytes, keptRecords, totalRecords, omittedRecords, note }`. Content records exclude `meta`. |

### 3.2 `session` record

| Field | Type | Description |
| --- | --- | --- |
| `kind` | `"session"` | Record type. |
| `schemaVersion` | `1` | Schema version. |
| `sessionId`, `projectId`, `projectName`, `sessionTitle` | string \| null | Session metadata from `sessions.json` / project store. |
| `agent` | `{ id, displayName, version }` | Agent id, display name (from the agent registry), version (from `meta.json` / `agent.launched`). |
| `model` | string \| null | Explicit session model, else the model reported by the agent (`null` = agent default). |
| `permission` | string | Session permission profile. |
| `claudeSessionId`, `threadId` | string \| null | Agent session id (Claude Code session id / Codex `thread_id`), both fields carry the same value. |
| `createdAt`, `updatedAt` | ISO-8601 strings | Session timestamps. |
| `turnCount` | integer | Number of runs/turns in the session. |
| `status`, `statusLabel` | string | Derived session status (latest turn; `idle` when no turns) and English label (`Completed` / `Failed` / `Stopped` / `Incomplete` / `Running` / `Missing` / `Not started`). |
| `startedAt`, `endedAt`, `elapsedMs` | string \| null, number \| null | First start, last end, sum of turn durations. |
| `usage` | object | `{ cumulativeTokens, lastRequestContextEstimate, turnsWithUsage, turnsWithoutUsage, cumulativeLabel, estimateLabel }`. `cumulativeTokens` is `null` (never `0`) when no turn reported usage. |
| `nativeLogs` | object | `{ included: false, available: false, note }`. |
| `note`, `warning` | string | Honest boundary + sensitive-content statements. |

### 3.3 `turn` record

One per session run, in session `runs[]` order.

| Field | Type | Description |
| --- | --- | --- |
| `kind` | `"turn"` | Record type. |
| `schemaVersion` | `1` | Schema version. |
| `turnIndex` | integer | `run.queued.turnIndex` or 1-based position. |
| `runId`, `parentRunId` | string \| null | Run id and parent run id. |
| `resumeOf` | `{ sessionId, parentRunId? }` \| null | Resume reference for continuation turns. |
| `goal` | string \| null | Turn goal (verbatim user input). |
| `status`, `statusLabel` | string | `succeeded` / `failed` / `cancelled` / `incomplete` / `running` / `missing` / `budget_exceeded` and label. |
| `exitCode` | number \| null | Process/agent exit code, when recorded. |
| `queuedAt`, `startedAt`, `endedAt`, `durationMs` | string/null, number \| null | Timing from the replayed log; `durationMs` is clamped to 0 on clock rollback. |
| `usage` | object \| null | Normalized last reported usage: `{ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens, totalTokens, contextEstimateTokens }`. |
| `error` | object \| null | `{ message, name, code, exitCode, reason, retryable }`. |
| `finalText` | string \| null | Final reply text from `run.finished` / status activity. |
| `userMessages` | array | Appended user messages `{ messageId, text, status, delivery, seq? }` (queued / delivered / cancelled). The initial `goal` is the direct user input. |
| `filesChanged` | array | `[{ path, change, sha256Before, sha256After }]` from `workspace.changed`. |
| `workspaceChanged` | object \| null | `{ files, patchSha256, headBefore, headAfter }`. |
| `outsideChanged` | array | `outside_changed` facts `{ seq, paths, gitChanged, detail }`. |
| `actions` | array | Post-terminal `actions.jsonl` records for the run (redacted as content). |
| `artifactRefs` | array | `[{ seq, name }]` for events whose full output is stored under `runs/<runId>/artifacts/<name>`. |
| `eventsCount` | integer | Number of event records for this turn. |
| `note` | string \| null | Notes (e.g. replay failure, missing events). |

### 3.4 `event` record

Every event record carries `kind: "event"`, `schemaVersion: 1`, `turnIndex`,
`runId`, `seq` (original event seq), `ts`, `type` (original event type) and
`category` (normalized item type).

| `category` | Source | Normalized fields |
| --- | --- | --- |
| `run_queued` | `run.queued` | `origin`, `model`, `baselineHead` |
| `run_started` | `run.started` | — |
| `agent_launched` | `agent.launched` | `agent{id, version}`, `permission` |
| `agent_session` | `agent.session` | `sessionId`, `model` |
| `assistant_message` | `agent.activity` kind `message` | `text`, `summary`, `truncated`, `artifact`, `sha256`, `parentToolUseId`, `toolUseId`, `subagent` |
| `thinking` | `agent.activity` kind `thinking` | `text`, `summary`, `truncated`, `artifact`, `sha256`, `parentToolUseId`, `toolUseId`, `subagent` |
| `tool_use` | `agent.activity` kind `tool_use` | `name`, `inputSummary`, `toolClass`, `command`, `description`, `parentToolUseId`, `toolUseId`, `subagent` |
| `tool_result` | `agent.activity` kind `tool_result` | `name`, `ok`, `output`, `truncated`, `artifact`, `sha256`, `parentToolUseId`, `toolUseId`, `subagent` |
| `command` | `agent.activity` kind `command` | `command`, `exitCode`, `ok`, `output`, `truncated`, `artifact`, `sha256`, `description`, `parentToolUseId`, `toolUseId`, `subagent` |
| `file_edit` | `agent.activity` kind `file_edit` | `path`, `tool`, `change`, `inputSummary`, `parentToolUseId`, `toolUseId`, `subagent` |
| `subagent` | `agent.activity` kind `subagent` | `description`, `prompt`, `subagentType`, `runInBackground`, `inputSummary`, `label`, `truncated`, `parentToolUseId`, `toolUseId`, `subagent` |
| `status` | `agent.activity` kind `status` | `subtype`, `isError`, `finalText`, `usage`, `totalCostUsd`, `durationMs`, `numTurns`, `errors`, `permissionDenials` |
| `approval` / `question` | `agent.activity` kind `approval` / `question` | `summary`, `text`, `raw` |
| `raw` | `agent.activity` kind `raw` or unknown kind | `activityKind`, `summary`, `stream`, `itemType`, `text`, `truncated`, `artifact`, `sha256`, `raw` |
| `user_message` | `user.message` | `messageId`, `text`, `status`, `delivery` (`queued` / `delivered` / `cancelled` / `failed`), `truncated` |
| `workspace_changed` | `workspace.changed` | `files[{path, change, sha256Before, sha256After}]`, `patchSha256`, `headBefore`, `headAfter` |
| `outside_changed` | `workspace.outside_changed` | `paths`, `gitChanged`, `detail` |
| `run_finished` | `run.finished` | `finalText`, `exitCode`, `truncated` |
| `run_failed` | `run.failed` | `exitCode`, `error{message, name, code, exitCode, reason, retryable}` |
| `run_cancelled` | `run.cancelled` | `reason` |
| `unknown` | any other event type | `summary`, `raw` (truncated JSON of the payload), `rawTruncatedBytes?` |

**Subagent hierarchy**: every `agent.activity` record includes
`parentToolUseId`, `toolUseId` and `subagent` (true when `parentToolUseId` is
set). A `subagent` record's `toolUseId` is the id referenced by its internal
activity records' `parentToolUseId`, keeping the tree traceable.

**Output truncation**: tool/command/user/thinking/message text is capped at
**32 KiB per record** (head only, never splitting a UTF-8 code point). Event
payloads from the runner are already capped at head 8 KiB + tail 2 KiB; the
transcript preserves the upstream `truncated.omittedBytes` and adds its own
omissions. When any omission exists the record gets
`truncated: { omittedBytes, marker: "[truncated: <N> bytes omitted]" }` and, when
the runner wrote one, `artifact: "<relative path under runs/<runId>/artifacts/>"`
so full output stays available in the run artifacts. `raw` payloads are capped
at 8 KiB.

## 4. HTML preview structure

Single self-contained `.html` file:

- `<!doctype html>`, `<meta charset="utf-8">`, CSP `<meta>`, inline `<style>`
  (system font stack, light/dark via `prefers-color-scheme`, print rules).
- **No `<script>`, no `<link>`, no external fonts/images/styles, no `src`/`url()`
  / `@import`, no inline event-handler attributes.** Assistant messages / final
  replies are rendered with `src/web/public/markdown.js` (escape-by-construction,
  unsafe link schemes dropped; its in-app copy/wrap `<button>`s are stripped).
  User input, thinking, tool/command output and raw payloads are rendered in
  escaped `<pre>` blocks. Everything is HTML-escaped with `escapeHtml`.
- **Session header**: status badge, redaction badge (`Redaction: best-effort` /
  `No redaction`), `Native logs: not included` badge, title, project,
  agent (+version), model, permission, session id, agent session id, created /
  updated, turns, elapsed, cumulative tokens (`—` when unreported, never `0`),
  context estimate (`≈ N tokens in context (estimate)`), the "not the model's
  full context" note, the sensitive-content warning, and a truncation banner
  when `meta.truncated`.
- **Turn block** (`<section class="turn" id="turn-N">`): status badge; meta
  grid (status, run id, parent run, resume-of, started/ended/duration, usage,
  context estimate, exit code); error block; **User input** (goal marked
  `direct`, appended `user.message` entries with `queued` / `delivered` badge);
  **Agent activity** in original order:
  - thinking → `<details class="event thinking"><summary>Thinking</summary>…`
    (collapsed by default, no `open` attribute),
  - tool call → `<details class="event tool-use">`, tool result →
    `<details class="event tool-result">`, command →
    `<details class="event command">` with output and truncation marker,
  - subagent → `<details class="event subagent">` with prompt and nested
    subagent activity grouped by `parentToolUseId`,
  - file edits, status / approval / question lines, workspace changed table
    (`path`, `change`, sha256 before/after, `patchSha256`, `headBefore`,
    `headAfter`; patch not embedded), outside-changed facts, raw / unknown
    events in collapsed `<details class="event raw">`, and compact lifecycle
    lines for `run.queued` / `run.started` / `agent.launched` /
    `agent.session` / terminal events.
  - **Final reply** (Markdown-rendered `finalText`) when not already shown as
    the last assistant message; footer line with final status, duration, tokens.
- **Footer**: `Generated locally by LOOM at <exportedAt>. Nothing was uploaded.`
  plus the redaction statement (`Best-effort only — patterns can miss secrets.
  Check the file before sharing.` or `Redaction: none — this file may contain
  secrets or personal data.`), the native-logs v0 note, the not-model-context
  note, and the truncation note when applicable.
- Sessions with no turns render the session header plus
  `No turns recorded in this session yet — this export contains session metadata only.`

## 5. Redaction (best-effort only)

**Default ON** (`redact=1`, dialog checkbox `Redact common secrets (best-effort)`
checked by default, per `docs/visibility.md` §6). `redact=0` disables it and
records `meta.redaction = "none"`. The UI shows the badge
`Redaction: best-effort` or `No redaction`, and never claims the result is
"sanitized" or "safe to share" — the dialog and footer say
`Best-effort only — patterns can miss secrets. Check the file before sharing.`

Rules (conservative replacements, all replaced with `[REDACTED]`):

| Rule | Examples |
| --- | --- |
| PEM private key blocks | `-----BEGIN RSA PRIVATE KEY----- … -----END …-----` → body replaced |
| Credentials in URLs | `https://user:secretpw@host/path` → `https://user:[REDACTED]@host/path` |
| Authorization header | `Authorization: Bearer xxx`, `Authorization: Basic xxx` |
| Bearer tokens | `Bearer <8+ token chars>` |
| Env-style uppercase assignments ending in a sensitive suffix | `ANTHROPIC_AUTH_TOKEN=…`, `OPENAI_API_KEY="…"`, `GITHUB_TOKEN=…`, `CLIENT_SECRET=…`, `PASSWORD=…` |
| Lowercase / JSON key assignments | `password=…`, `"password": "…"`, `secret: …`, `api_key: …`, `"token": "…"`, `client_secret=…` |
| Provider key shapes | `sk-…` / `sk-ant-…` / `sk-proj-…`, `sk_live_…`, `ghp_…` / `gho_…` / `ghu_…` / `ghs_…` / `ghr_…`, `github_pat_…`, `AKIA…` (16 uppercase), `xoxb-…`, `glpat-…`, `AIza…` |
| JWTs | `eyJ….….…` |
| Long random token strings | `[A-Za-z0-9_-]{40,}` containing both letters and digits |

**Linear redaction (QA F2-01).** Two rules used to be quadratic on long
single-token runs and are now linear, with identical matching semantics:

- `long-token`: `/[A-Za-z0-9_-]{40,}/g` finds maximal token-character runs in
  one pass; each run is checked in O(len) by `longTokenCore`. Leading/trailing
  `-` are kept (they are non-word chars, so the original `\b` boundaries never
  included them); the run's core is redacted iff it is ≥ 40 chars and contains
  at least one ASCII letter and one digit. No lookaheads, no backtracking. This
  also fixes the hyphenated-run case (`a-b` repeated) that was quadratic through
  word-boundary retries.
- `url-credentials`: a single `indexOf('://')` scan locates each separator,
  walks back over scheme chars `[A-Za-z0-9+.-]` to the leftmost letter (case-
  insensitive), then parses `user:pass@` forward. Output is byte-for-byte the
  same `$1[REDACTED]@` as the old regex. This was the rule responsible for the
  QA `redactText('X'.repeat(n))` / `QUJD` timings (the `[a-z][a-z0-9+.-]*`
  scheme prefix retried at every position of a long letter run).

The regression suite (`test/transcript.test.js`) asserts `redactText` on 32k
`X`, 32k `QUJD`, 64k `X`, 33k hyphenated runs and 33k hyphenated tokens with
generous thresholds (< 200 ms for 32k/33k, < 400 ms for 64k) plus unchanged
output for letter-only runs and `[REDACTED]` for tokens containing a digit.

**No false positives on common non-secrets**: `inputTokens: 1200`,
`maxTokens: 8192`, `MAX_TOKENS=100`, `TOKEN_COUNT=3`, `tokenCount=7`,
`input_tokens: 1200`, the phrase `password reset flow`, `NormalTokenizer`,
file paths (`src/transcript.js`), normal URLs (`https://example.com:8080/path`),
`git@github.com:org/repo.git`, `sk-learn`, and short lowercase identifiers are
left untouched (covered by `test/transcript.test.js`).

**Known limitations** (be honest):

- Heuristics can miss secrets (novel formats, obfuscated/split values, values
  without a recognizable key or prefix, secrets in images/binary output).
- **Structural fields are not redacted**: ids (`sessionId`, `runId`,
  `claudeSessionId`, `messageId`, `toolUseId`), timestamps, hashes/sha256,
  paths/filenames, model/permission/agent names. If a secret sits in one of
  those fields it will not be masked (unless the path/name itself is exposed in
  a content field, where the patterns apply). A path printed inside command
  output is content and is scanned.
- Redaction is applied to string values except those structural keys; numbers
  and booleans are never rewritten.
- Redaction does not remove the fact that sensitive material existed or may be
  referenced indirectly (e.g. artifact filenames, sha256).
- `redactions` in `meta` is the count of replacements made in the exported
  (budget-kept) records, not proof of completeness. Records dropped by the
  size budget are never redacted, so they do not contribute to the count.
- Previewing with the dialog's `Preview HTML` link uses the current checkbox
  state; a downloaded file records the state used on the server (`meta.redaction`
  and `X-Loom-Transcript-Redaction`).

## 6. Size limits and truncation

- **Per-record output cap**: 32 KiB of UTF-8 per text/output record, plus the
  runner's existing head 8 KiB + tail 2 KiB event cap; omitted bytes are
  reported as `truncated: { omittedBytes, marker }`, and the artifact reference
  is kept (`artifactRefs` / `artifact`). Full artifacts are never read or
  embedded.
- **Total export cap**: default **20 MiB** (`DEFAULT_MAX_EXPORT_BYTES =
  20 * 1024 * 1024`) of JSONL record bytes, adjustable via `maxBytes` (1024 …
  20 MiB) for tests/diagnostics. **Budget first, then redaction**: records are
  added in order (meta, session, then each turn record and its events) and the
  size budget is evaluated on the raw record before redaction; when the next
  record would exceed the budget, the export **stops adding records** (never
  splitting a JSON line) and that record plus everything after it is **never
  redacted** (no CPU/memory spent on omitted content). Because redaction can
  change a record's serialized size, the redacted line is re-checked against
  the budget before it is kept, so the redacted output still fits. The session
  record is always kept, `meta.truncated` becomes `true`, and
  `meta.truncation` records `{ limitBytes, keptRecords, totalRecords,
  omittedRecords, note }`. JSONL stays valid JSON-per-line; JSON and HTML are
  built from the same bounded records, and HTML shows the banner
  `Export truncated: reached the <N> byte limit; remaining turns/events were omitted.`
  The API reports this via `X-Loom-Transcript-Truncated: 1`; the export dialog
  shows a human message: `The export reached the 20 MiB limit and is marked as
  truncated — later turns/events were omitted from the file.`
  (This slice replaces the earlier 200 MB hard-stop sketch with a 20 MiB
  graceful stop-and-mark budget, per the slice-2 brief.)
- **Performance evidence** (`experiments/shell/transcript-fix/README.md`):
  synthetic 700-command-event session with 40 KB pure-letter output each
  (28 MB events) exports JSONL+HTML in well under a second on this machine
  and truncates at 20 MiB; before the fix the same shape blocked for minutes
  (QA baseline: `X` 32k = 420 ms, 64k = 1698 ms; huge session > 180 s).
  Regression tests: `redactText` thresholds above, and a synthetic large
  pure-letter session export bounded at < 5 s per stage with truncation and
  kept-only redaction counts asserted.

## 7. UI (English default)

- **Session header `⋯` menu**: `Preview transcript` (opens the self-contained
  HTML inline in a new tab, using the current redaction default ON) and
  `Export transcript…` (opens the modal dialog). The shared modal/native
  `<dialog id="transcript-dialog">` closes on `Esc`, backdrop click, Close, and
  restores focus to its trigger; Tab focus is trapped; all copy is English and
  uses the existing theme tokens/modal styles.
- **Dialog content**:
  - what is exported (per turn: user messages, agent output, thinking, tool
    calls, commands, file changes, usage, duration, status, diff summary) and
    the visible note that it does **not** reconstruct the model's real context;
  - session summary line (title · turns · agent · model, or
    `No turns recorded yet — the export contains session metadata only.`).
    The model is the real reported model, matching the transcript header
    (`session.model`, else the agent-reported model from run meta /
    `agent.session`, else the latest turn's model; `default` only when nothing
    was reported — QA F2-03);
  - Format: `JSONL (normalized records, one JSON object per line)` /
    `HTML preview (self-contained single file, opens offline)`;
  - `Redact common secrets (best-effort)` — checked by default — plus the
    best-effort note;
  - sensitive-content warning (always visible);
  - disabled, unchecked `Include raw native agent logs (uncleaned; may contain
    more)` with the exact D13 sentence
    `Native logs aren't available for this agent yet.` and the honest
    explanation (QA F2-05);
  - size-limit note (20 MiB, stop + truncated marker);
  - actions: `Close`, `Preview HTML` (new tab), `Download` (selected format;
    file name `loom-<sessionId>-transcript.<ext>`; uses a Blob download; nothing
    is uploaded). Errors are shown inline in human language (404 session gone,
    400 invalid request, service unreachable, truncated warning).
- No new primary top-bar button; the existing `Export patch` button is
  unchanged. The dialog is reachable for historical/failed/closed sessions and
  for sessions with no turns (metadata-only export).

## 8. Example

`GET /api/sessions/ses_20261231090000_fixture1/transcript?format=jsonl&redact=1`

```jsonl
{"kind":"meta","schemaVersion":1,"spec":"loom-transcript/1","exportedAt":"2026-12-31T12:00:00.000Z","redaction":"best-effort","redactions":7,"includesNativeLogs":false,"note":"Recorded session events only. This is not the model's full context: system prompt, injected skills/MCP and compaction summaries are not exposed by the agent.","warning":"Heads up: transcripts record prompts, file paths, command output, environment values and anything the agent printed. They may contain secrets or personal data. Review before sharing.","truncated":false,"truncation":null}
{"kind":"session","schemaVersion":1,"sessionId":"ses_20261231090000_fixture1","projectId":"prj_...","projectName":"Demo Project","sessionTitle":"...","agent":{"id":"claude-code","displayName":"Claude Code","version":"2.1.0"},"model":"sonnet","permission":"default","claudeSessionId":"11111111-1111-4111-8111-111111111111","threadId":"11111111-1111-4111-8111-111111111111","createdAt":"...","updatedAt":"...","turnCount":2,"status":"failed","statusLabel":"Failed","usage":{"cumulativeTokens":2550,"lastRequestContextEstimate":500,"turnsWithUsage":2,"turnsWithoutUsage":0,...}}
{"kind":"turn","schemaVersion":1,"turnIndex":1,"runId":"run_20261231090000_aaaaaaaa","parentRunId":null,"resumeOf":null,"goal":"...","status":"succeeded","statusLabel":"Completed","exitCode":0,"durationMs":18000,"usage":{...},"error":null,...}
{"kind":"event","schemaVersion":1,"turnIndex":1,"runId":"run_...","seq":10,"ts":"...","type":"agent.activity","category":"command","activityKind":"command","parentToolUseId":null,"toolUseId":"toolu_1","subagent":false,"command":"npm test","exitCode":1,"ok":false,"output":"FAIL ...\nBearer [REDACTED]\n...","truncated":{"omittedBytes":2048,"marker":"[truncated: 2048 bytes omitted]"},"artifact":"tool_outputs/toolu_1.txt"}
...
```

A complete sample JSONL and self-contained HTML (redacted and unredacted) are
in `experiments/shell/transcript-export/`.

## 9. Tests & evidence

- `test/transcript.test.js`: builder structure and every category (user,
  assistant, thinking, tool_use/tool_result, command, file_edit, subagent tree
  by `parentToolUseId`, workspace changed/outside changed, usage, status,
  unknown events, multi-turn resume, failed turn), redaction hits/no-false-
  positives, JSONL line order, HTML escaping (including `<script>` and
  `onerror=` injection), no scripts/external resources, collapsed `<details>`,
  size-limit truncation, sessions with no runs, missing run events, usage
  normalization/formatting, linear long-token/url redaction timing bounds,
  budget-first huge pure-letter session export + 20 MiB truncation, and
  `resolveReportedModel` precedence.
- `test/transcript-web.test.js`: API jsonl/html/json, redaction default ON and
  `redact=0`, headers/Content-Disposition/CSP, 404/400/405, `maxBytes`
  truncation, no-run session, read-only data directory snapshot, session
  detail `reportedModel`.
- `test/ui-static.test.js`: entry points, dialog markup/copy, disabled native
  logs option (exact D13 copy), redaction default, English strings, CSS tokens,
  server route, doc pointers, dialog model helper precedence (`transcriptSessionModel`),
  and the slice-1 QA P3 fixes.
- `experiments/shell/transcript-export/`: README with reproduction commands,
  sample JSONL/HTML (redacted/unredacted), UI dialog screenshots at 1280×800
  and 960×640, size-limit record, and the slice-1 P3 layout/ARIA evidence.
- `experiments/shell/transcript-fix/`: QA slice-2 P2/P3 fix evidence —
  before/after redaction benchmarks, large pure-letter session export timings,
  full test output (`README.md`, `benchmark.mjs`, `results.json`).

## 10. Backlog / known limitations (not changed this round)

- **F2-02 (P3, filename format)**: downloads still use
  `loom-<sessionId>-transcript.{jsonl,html,json}` rather than
  `loom-transcript-<project-slug>-<session-slug>-<YYYYMMDD-HHmm>.*`. Content,
  headers and identification are unaffected; aligning the name is deferred.
- **F2-04 (P3, preview pagination)**: `Preview transcript` still opens the full
  self-contained HTML (bounded by the 20 MiB export budget) in a new tab; the
  spec's 20 turns / 100 KB `Show more` pagination is deferred to follow-up work
  (planned with the slice 4 Transcript tab). Large sessions benefit from the
  budget-first export; the preview cost is still proportional to the kept HTML.
- **Native logs (D13)**: checkbox stays disabled with
  `Native logs aren't available for this agent yet.`; locating per-agent
  session files requires a verified path-resolution spike and is not
  implemented.
