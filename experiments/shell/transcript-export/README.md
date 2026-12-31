# Visibility slice 2 — transcript export / preview (issue #8) + slice 1 QA P3 follow-ups

Date: 2026-12-31 · Worker branch: `yobdcdoll/loom-slice2` (worktree
`D:\workspace\orca-workspace\loom\loom-slice2`) · Feature branch target:
`feat/transcript-export`.

Everything here is generated from a **deterministic synthetic fixture**
(`test/_transcript-fixture.js` — a two-turn session: turn 1 succeeded with
thinking, tool calls, a command, an edit, a subagent with internal activity,
an appended user message, a workspace change, an outside-change fact, an
unknown event and XSS payloads; turn 2 is a failed resume turn; plus a session
with no runs). **No real Claude or Codex calls were made**; the Running-row
check uses an in-process fake slow adapter.

## Reproduce

```bash
# 1. Sample JSONL / HTML + redaction before/after + size-limit record (no browser needed)
node experiments/shell/transcript-export/make-samples.mjs

# 2. UI dialog screenshots + HTML preview screenshots + slice-1 P3 layout/ARIA evidence
#    (needs the local `agent-browser` CLI; starts demo-server.mjs as a child process)
node experiments/shell/transcript-export/capture.mjs

# 3. Tests
node --test test/transcript.test.js test/transcript-web.test.js test/ui-static.test.js
node --test "test/*.test.js"
```

`make-samples.mjs` starts the real `createWebServer` against the fixture and
fetches the real HTTP endpoint; `capture.mjs` spawns `demo-server.mjs` (real
server + real public assets + fake slow adapter), drives `agent-browser`, and
rides the same synthetic fixture. Temporary data lives under the OS temp dir
and is removed on exit.

## Files

| Path | What it is |
| --- | --- |
| `make-samples.mjs` | Generates `samples/*` and `size-limit.json` through the real HTTP endpoint. |
| `demo-server.mjs` | Evidence server: fixture data + fake slow adapter, prints `LOOM_DEMO_READY {url,…}`. |
| `capture.mjs` | Browser evidence: dialog screenshots/metrics, interactions, HTML preview shots, slice-1 P3 layout + ARIA checks. |
| `samples/sample.transcript.redacted.jsonl` | Complete normalized JSONL (`loom-transcript/1`, `redact=1`, default 20 MiB budget; 36 records). |
| `samples/sample.transcript.unredacted.jsonl` | Same with `redact=0` (synthetic planted secrets visible — test values only). |
| `samples/sample.transcript.redacted.html` | Complete self-contained HTML preview (`redact=1`): inline CSS, no scripts, no external resources. |
| `samples/redaction-before-after.txt` | Before/after text excerpts for a command event and an assistant message + redaction metadata + XSS escaping flags. |
| `samples/size-limit.truncated.jsonl` / `.html` | Output for `maxBytes=2048` (stop adding + truncated marker + HTML banner). |
| `size-limit.json` | Size-limit + 400/404 behavior record. |
| `ui/export-dialog-1280x800.png` | Export transcript dialog at 1280×800 (session ⋯ → Export transcript…). |
| `ui/export-dialog-960x640.png` | Same dialog at 960×640 (fits with internal scroll, no horizontal overflow). |
| `ui/session-page-with-running-1280x800.png` | Session page with a long-model active run in the 272px sidebar. |
| `ui/running-long-model-1280x800.png` | Slice-1 P3-① check: long model name in the Running row at 1280×800. |
| `ui/html-preview-top-1280x800.png` | Self-contained HTML preview: session header, badges, honest notes, turn 1 start. |
| `ui/html-preview-turn1-1280x800.png` | HTML preview: agent activity (collapsed details, user input). |
| `ui/html-preview-subagent-details-1280x800.png` | HTML preview with thinking/command/subagent `<details>` expanded to show nested subagent activity. |
| `ui-metrics.json` | Dialog metrics at 1280×800 and 960×640 + interaction checks. |
| `slice1-p3-fixes.json` | Running-row layout metrics and ARIA snapshots for the slice-1 QA P3 fixes. |

## Transcript export evidence summary

### Formats & content

- JSONL: 36 records (`meta`, `session`, then per turn: `turn` + events in
  original `seq` order; 23 events in turn 1, 9 in turn 2). Every record is
  standalone JSON with `schemaVersion: 1`. Unknown `future.event` is preserved
  as `category: "unknown"` with a truncated raw payload.
- Content verified: goal, appended user messages with `queued`/`delivered`
  delivery, assistant messages, thinking, tool_use/tool_result, command
  (`exitCode`, `ok`, output, `[truncated: 2048 bytes omitted]` + artifact
  reference), file_edit, subagent call + 4 nested activity events linked by
  `parentToolUseId`/`toolUseId`, status/usage, workspace changed (2 files,
  `patchSha256`, `headBefore`/`headAfter`), outside_changed, per-run
  `actions.jsonl` summary, turn resume fields (`parentRunId`, `resumeOf`),
  failed turn error.
- Assets not embedded: `workspace.patch` and `artifacts/tool_outputs/toolu_1.txt`
  contain sentinel strings; both are absent from JSONL and HTML.

### Redaction (`redact=1` default; `redact=0` opt-out)

`redactions=16` on the fixture. Planted synthetic samples (ANTHROPIC_AUTH_TOKEN,
Bearer, `password=hunter2`, API_KEY, URL credentials, long random token, ghp_,
sk-proj-, github_pat_) are all replaced with `[REDACTED]` in JSONL and HTML.
Non-secrets stay intact: `maxTokens: 8192`, `inputTokens: 1200`, `tokenCount=7`,
`password reset flow`, `src/transcript.js`, normal URLs, etc. Exact lines are in
`samples/redaction-before-after.txt`; the rules and limitations (heuristic,
structural ids/timestamps/hashes/paths excluded) are documented in
`docs/architecture/transcript-export.md` §5. The UI shows
`Redaction: best-effort` / `No redaction` and never says "sanitized".

### HTML safety

`samples/sample.transcript.redacted.html`: starts with `<!doctype html>`,
contains CSP `default-src 'none'; style-src 'unsafe-inline'`, no `<script` tag,
no `<link>`/`<img>`/`<iframe>`, no inline `on*=` handler attributes, no
`javascript:` hrefs. The injected goal/assistant/final `<script>` and
`onerror=` payloads appear escaped (`&lt;script&gt;…`). Thinking / tool /
command / subagent / raw blocks are `<details>` elements without `open`.

### Size limit (default 20 MiB; `maxBytes` diagnostic)

`size-limit.json` (fixture full JSONL = 17,724 bytes / 36 records; request
`maxBytes=2048`): HTTP 200, `X-Loom-Transcript-Truncated: 1`, response 2,362
bytes with 2 records (meta + session; `meta.truncated: true`,
`meta.truncation = { limitBytes: 2048, keptRecords: 1, totalRecords: 35,
omittedRecords: 34 }`), every line valid JSON; HTML shows the banner
`Export truncated: reached the 2048 byte limit; …`. Invalid params:
`format=xml` → 400 `INVALID_FORMAT`, `redact=yes` → 400 `INVALID_REDACT`,
`native=1` → 400 `NATIVE_LOGS_UNAVAILABLE`, `maxBytes=100` → 400
`INVALID_MAX_BYTES`; missing session → 404 `SESSION_NOT_FOUND`.

### UI dialog (`ui-metrics.json`)

- 1280×800: dialog 520×638, no horizontal overflow, doc overflow 0;
  960×640: 520×616 with vertical scroll (`scrollHeight 636`, client 614), no
  horizontal overflow.
- Defaults: JSONL radio checked, `Redact common secrets (best-effort)` checked,
  native-logs disabled + unchecked with label
  `Include raw native agent logs (uncleaned; may contain more)` and the D13 note
  `Native logs aren't available for this agent yet.`
- Context note, sensitive-content warning, best-effort note, native v0 note and
  20 MiB size note are all rendered; no script in the dialog.
- Interactions: unchecking redaction updates the Preview HTML link
  (`redact=1` → `redact=0`); selecting HTML format works; `Esc` closes the
  dialog and returns focus to the `⋯` menu summary (the export button lives in
  the closed menu); backdrop click and Close button both close; dialog HTML
  preview screenshots show the session header + turns rendered offline.

## Slice 1 QA P3 follow-ups (included here per coordinator request)

### P3-① — Running row meta line no longer overflows at 272px

`slice1-p3-fixes.json` → `layout` (fake active run with model
`Claude Sonnet 4.5 Extended Context Preview (experimental)`, project
`Long Model Project`, activity `Fixing the login redirect bug`):

| Metric (1280×800 and 960×640) | Value |
| --- | --- |
| Sidebar width | 272px |
| `.running-meta` client / scroll width | 225 / 225 → **overflow 0px** |
| `.running-row` overflow | 0px |
| Document horizontal overflow | 0px |
| `.running-project` | 56px, ellipsis, `title="Long Model Project"` |
| `.running-agent` (shortened model, 18 chars) | 82px, text `Claude Code · Claude Sonnet 4.5 …`, `title="Claude Code · Claude Sonnet 4.5 Extended Context Preview (experimental)"` |
| `.running-activity` | 74px (gets the remaining space), ellipsis, `title` full |
| Row tooltip | full model + project + activity |

CSS: `.running-project` max-width 56px, `.running-agent` max-width 82px (both
`min-width: 0`, `flex: 0 1 auto`), `.running-activity` `flex: 1 1 0` with
`min-width: 48px`. JS: `runningModelLabel` clips to 18 chars,
`runningAgentModelTooltip` keeps the full model for `title` tooltips.

### P3-② — Hidden Running section resets ARIA state

From the browser (`slice1-p3-fixes.json` → `aria`):

| Phase | hidden | section `aria-label` | count `aria-label` | count text | heading `title` |
| --- | --- | --- | --- | --- | --- |
| after active run cancelled (hidden) | true | `Running sessions` | `Running sessions` | `` | null |
| new run started (shown) | false | `Running, 1 session` | `Running, 1 session` | `1` | `Running, 1 session` |
| run cancelled again (hidden) | true | `Running sessions` | `Running sessions` | `` | null |

The hidden branch in `renderRunningSection` now resets the section/count
`aria-label`s to the base `Running sessions`, clears heading/count `title`s and
removes any list `aria-label`; the shown branch sets section + count
`aria-label` to `Running, N session(s)`. Static assertions for both P3 fixes are
in `test/ui-static.test.js`.
