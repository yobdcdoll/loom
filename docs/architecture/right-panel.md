# Right tool panel (issue #8 slice 4)

Status: implemented in slice 4 (English default UI, dark/light themes). Source:
`src/web/public/index.html`, `src/web/public/app.js`,
`src/web/public/styles.css`, `src/web/public/right-panel-model.js`,
`src/web/public/path-utils.js`; backend `src/paths.js`, `src/files.js`,
`src/changes.js`, routes in `src/web/server.js`. Tests:
`test/right-panel-api.test.js`, `test/right-panel-model.test.js`,
`test/right-panel-ui.test.js`, `test/ui-static.test.js`. Evidence:
`experiments/shell/right-panel/`.

This slice adds the T3-style, read-only right tool panel of the Session view:
**Files · Diff · Preview · Transcript**. The center timeline, composer, queue
tray and per-run SSE stream are untouched: opening or switching the panel never
remounts `#session-turns` and never reconnects SSE.

## 1. Layout, width and memory

- **Three-column session view**: `#view-session` is a flex row of
  `.session-center` (top bar, scroll area, dock — the existing session DOM) and
  `aside#right-panel`. When the panel is closed the center column is identical
  to the pre-slice layout. The panel is **closed by default (D12)**.
- **Width**: 360–480 px (`PANEL_MIN_WIDTH = 360`, `PANEL_MAX_WIDTH = 480`,
  default `400`). The 8 px hit area `#right-panel-resize` on the left edge is a
  `role="separator"` (`aria-valuemin="360"`, `aria-valuemax="480"`,
  `aria-valuenow`). Pointer drag clamps every move to 360–480; keyboard
  `←`/`→` step 16 px, `Home` = 360, `End` = 480. No draggable position can
  shrink the center below usable width because the width is clamped; in the
  tight 960–1279 px range the inline width is additionally capped so the center
  keeps about 360 px (the 360 px panel minimum wins when both cannot fit), while
  the preferred width stays remembered and is re-applied when space allows.
  **Live resize (P3 / F4-03)**: the `resize` listener re-runs `rpApplyLayout()`
  immediately, so the inline panel is re-clamped to the current viewport (360
  minimum, 480 maximum, and the center-min cap) and the drawer mode/scrim switch
  together when the window crosses 960 px — without a reload. The remembered
  width is only the user preference; the applied width is always
  `effectiveInlineWidth(preferred, maxInline)`.
- **Narrow viewports (< 960 px, i.e. `max-width: 959px`)**: the panel becomes an
  **overlay drawer** (`position: fixed; right: 0; width: min(420px, 92vw)`) with
  a scrim (`rgba(0, 0, 0, 0.55)`) over the center. It does not squeeze the
  session; the scrim click, the panel close button, `Esc` (when focus is not in
  an input/textarea/select/contenteditable and no dialog/menu is open) close
  it. The resize handle is hidden in drawer mode. The breakpoint is driven by
  CSS `@media (max-width: 959px)` and a `matchMedia('(max-width: 959px)')`
  listener that keeps the JS mode in sync. There is no horizontal page overflow
  at 640×427.
- **Per-session memory** (`localStorage`, key `loom.rightPanel.sessions`):
  `{ [sessionId]: { v: 1, open, width, tabs, activeId, selectedFile, mdSource,
  wrapLines, filesFilter, diffScope } }`. A new session starts from defaults
  (closed, width 400, tabs Files/Diff/Preview/Transcript, active `files`).
  Restoring validates every field (`normalizePanelState`): unknown tab kinds or
  duplicate kinds are dropped, an unknown `activeId` falls back to the first
  tab, an invalid `selectedFile` (traversal, absolute path) becomes `null`,
  width is clamped. Storage errors fall back to defaults; the store keeps at
  most 100 sessions. Nothing is written to the server data directory.
- **Session header toggle**: `#session-panel-toggle` (icon button, in
  `.session-actions` beside Export patch and `⋯`), `aria-controls="right-panel"`,
  `aria-expanded`, English `title="Files, diff, preview and transcript (Ctrl+B)"`.
  `Ctrl/⌘+B` toggles the panel when the session view is active and focus is not
  in an editable field.
- **Tab strip (T3-style)**: `role="tablist"` (`#right-panel-tabs`) with
  `role="tab"` buttons (`aria-selected`, `aria-controls="right-panel-body"`,
  roving `tabindex`), per-tab close `×` (`aria-label="Close <label> tab"`), a
  `+` picker (`#rp-add-menu`, `aria-label="Add tab"`) that re-opens closed tabs
  (only one instance of each kind; at most 12), and the panel close button
  (`#rp-close-btn`, `aria-label="Close panel"`). `←`/`→`/`Home`/`End` move and
  activate tabs. Closing the active tab activates its neighbour; closing all
  tabs shows `No tabs open · Use + to open a panel tab.`. Switching tabs never
  interrupts the running turn, composer or queue tray.
- **Focus**: opening a file or diff from the timeline moves focus to the panel
  body (`tabindex="0"`), not into an input; closing the panel from inside
  returns focus to the header toggle. The panel header shows a title
  (`Session tools`).

## 2. Files tab (read-only)

- Shows the project's bounded flat file listing (`GET /api/sessions/:id/files`),
  a client-side `Filter files` box, an `Open file by path…` input (project-
  relative, Enter or `Open`; the same path validation as the API), and a
  refresh button.
- **Show ignored (.gitignore) switch (F4-02)**: a checkbox `Show ignored
  (.gitignore)` (`#rp-show-ignored`, default **off**, remembered per session)
  sits under the filter box. Off (default): `.gitignore`-ignored files and
  ignored directories are hidden (ignored directories are not traversed). On:
  the list is fetched with `?ignored=1`, ignored entries appear with an
  `IGNORED` badge (`rp-file-ignored`, muted italic row style) and clicking
  them opens Preview with `ignored=1`; toggling also clears the cached file
  views so Preview re-evaluates the ignore decision. `.git` / `node_modules`
  and the rest of the default skip list stay hidden even with the switch on.
- Each row is a mono relative path with a size and, for files reported by the
  session's archived `workspace.changed` data, a change letter badge
  (`A` added / `M` modified / `D` deleted / `R` renamed). Clicking a row opens
  that file in the **Preview** tab (adding and activating Preview if it was
  closed) and persists `selectedFile`.
- Empty state: `No files to show.`; filter miss: `No files match “…”`;
  truncation note: `Showing the first 2,000 files.`; errors use an honest error
  block with Retry.
- The listing excludes `.git`, `node_modules`, `__pycache__`, `.next`, `dist`,
  `build`, `target`, `coverage`, `.venv`, `venv`, `.hg`, `.svn`, skips
  symlinks entirely (never followed), caps at 2000 files and depth 12, and is
  sorted deterministically.
- **`.gitignore` support (F4-02)**: the project root `.gitignore` and nested
  `.gitignore` files (outermost first, deeper files override their parent) are
  parsed by the zero-dependency `src/gitignore.js` (shared with `/file`):
  blank lines/`#` comments, `!` negation, trailing `/` directory-only (matches
  the directory and everything below it), leading `/` or any inner `/`
  anchored to the `.gitignore`'s directory, otherwise basename matching at any
  depth, `*` (within a segment), `?` (one non-`/` char), `**/` (zero or more
  dirs) and trailing `/**` (everything inside). A file cannot be re-included
  when a parent directory is ignored (git semantics, e.g. `secret/` +
  `!secret/keep.txt` stays ignored). Ignored files still get their `changed`
  annotation when listed with `ignored=1`. Documented limits: no `[abc]`
  character classes, no `\` escapes/`\#`/`\!`, no `.git/info/exclude` or
  global `core.excludesFile`, and no tracked-file exceptions (a tracked file
  matching a rule is still treated as ignored). Symlinked `.gitignore` files
  are not read.

## 3. Diff tab

- Header: `Changes in this session` (or `Changes in Turn N` when opened from a
  turn card) · `N files` · `+X −Y` (green/red, tabular) · note
  `Changes in this session · vs session start` (turn scope: `Changes recorded
  in this turn · vs turn start`). Actions: **Copy patch** (ghost), **Export
  patch** (secondary; the single export location — the session header
  `Export patch` button opens this tab and triggers the same export), refresh,
  and `Show session changes` when in turn scope. While a turn is running the
  tab shows `Changes appear when the turn ends.` and refreshes when the turn
  ends (invalidation + re-fetch on the live `summary` event).
- Per-file rows: status badge (`Modified` / `Added` / `Deleted` / `Renamed`),
  mono path, `+N −M` (or `Binary` / `Hash manifest`), copy-path button. Click
  expands the file:
  - unified diff with hunk header rows (`@@ -a,b +c,d @@ …`), line-number
    gutter (old number for deletions, new number for additions/context), sign
    column (`+` / `−`), and **line-level add/delete highlighting** using
    `--diff-add-bg` / `--diff-add-text` / `--diff-del-bg` / `--diff-del-text`
    (same `.dl.add` / `.dl.del` / `.dl.ctx` classes as the existing diff card);
  - `Open in Preview` (opens the file in the Preview tab);
  - `Show raw patch` toggles the raw archived section (hidden by default, so no
    `diff --git` lines are shown by default);
  - binary files show `Binary file; no text diff.`; manifest-only files show
    path / change / sha256 before / after.
- **Empty state**: `No changes yet in this session.` (turn scope: `No changes
  in this turn.`). **Outside changes** (from archived `workspace.outside_changed`)
  are listed as-is with the notice `Changes outside the project directory are
  listed as-is.`; paths are displayed as data and never read.
- **Refresh**: on turn end the panel invalidates cached changes/files/file
  previews/transcript preview for the session and re-renders the active tab;
  the refresh button also forces a re-fetch.
- **Timeline relationship**: the per-turn compact “Changes this turn” summary
  card is kept (no regression) and gains a **View diff** button that opens this
  tab scoped to that turn; file paths inside the card open the file in Preview.

## 4. Preview tab

- Default state: `No file selected · Select a file in Files to preview it.` with
  an `Open Files` action. Otherwise a viewer opens the session's selected file
  (`GET /api/sessions/:id/file?path=…`).
- **Plain-text / code viewer (D15)**: mono 13/21, line-number gutter, `Wrap
  lines` toggle (off = horizontal scroll), `Read-only` label, size / line count
  / CRLF indicator, copy path, reload. **No syntax highlighting.** Line rows are
  rendered from the pure `buildLineRows` helper (first 5,000 lines; longer files
  show `Showing the first … of N lines.` and stay scrollable). Empty files show
  `(empty file)`.
- **Markdown preview**: `.md` / `.markdown` / `.mdown` / `.mkd` / `.mdx` files
  render with the shared `src/web/public/markdown.js` rules (headings, lists,
  tables, bold/italic, inline code, fenced code with copy/wrap, links, quotes;
  **raw HTML is escaped**; unsafe link schemes are dropped). A `Rendered |
  Source` segmented control switches to the mono source viewer (also with
  `Wrap lines`). YAML frontmatter is stripped from the rendered view and kept
  in Source.
- **Images / SVG / binary are never rendered (D15)**: image extensions
  (`png, jpg, jpeg, gif, webp, bmp, ico, svg, tif, tiff, avif, heic, pdf`) are
  classified client-side and skip the request; other files rejected by the
  API with `BINARY_FILE` (415 — NUL bytes, binary magic or invalid UTF-8,
  regardless of extension) show the placeholder
  `Binary/image preview is not available in this version.` plus the size and
  path. Markdown image references become the muted text `Image not shown in
  preview: <path>` (external images are never loaded).
- **Cache / no request loop (F4-01)**: file views are cached per
  `(session, ignore mode, path)` with statuses `loading | ready | placeholder |
  error`. Every settled status — including `placeholder` and `error` — is a
  terminal cache entry; rendering or the loader's `.finally()` re-render never
  issues a new `/file` request. An in-flight `loading` entry is never
  duplicated, so a 415/403/404/413 file is fetched exactly once and the
  placeholder/error state stays stable. Only an explicit **Reload file**
  (icon) or **Retry** action passes `force: true` and re-fetches once; a
  Show-ignored toggle changes the cache key/mode. The pure guard is
  `shouldFetchFileView(existing, { force })` in `right-panel-model.js`.
- **Ignored files (F4-02)**: opening a `.gitignore`-ignored path while the
  Show ignored switch is off gets `403 IGNORED_FILE`; Preview shows the error
  block titled `Ignored file` with the copy `This file is ignored by
  .gitignore. Turn on "Show ignored (.gitignore)" in Files to preview it.`
  and a `Show ignored and reload` action (which turns the switch on, clears
  the ignore-mode caches and reloads once). With the switch on, the request
  carries `ignored=1` and the file is shown normally.
- **Markdown links**: external links open as usual (`target="_blank"
  rel="noopener"`); relative links resolve against the current file's directory
  (`resolveRelativeHref`) and open inside Preview when they stay inside the
  project; otherwise the notice `This file is outside the project directory.`
  is shown.
- **Error copy**: 1 MiB cap → `This file is too large to preview (max 1 MB).`;
  missing → `This file isn’t available. It may have been moved or deleted.`;
  outside project → `This path points outside the project directory.`;
  ignored by `.gitignore` → the `IGNORED_FILE` copy above (`Ignored file`);
  invalid path → the server message / `This path is not valid.`; binary →
  placeholder above; network error → Retry.

## 5. Transcript tab

- Reuses slice 2 without re-implementing the backend: the panel fetches
  `GET /api/sessions/:id/transcript?format=html&redact=1` (the self-contained,
  script-free, CSP-protected HTML) and renders it in a sandboxed
  `<iframe sandbox="" srcdoc=… referrerpolicy="no-referrer">` — no scripts, no
  external resources, nothing uploaded. Header shows `Transcript preview` and
  `Redaction: best-effort`; the slice-2 note is shown above the frame.
- Actions reuse the existing slice-2 flows: **Preview transcript** (opens the
  HTML preview in a new tab) and **Export transcript…** (opens the existing
  `#transcript-dialog` with JSONL/HTML, redaction ON, native logs disabled),
  plus a reload button. Error state: `Transcript preview unavailable` with
  Retry.
- Files, Diff, Preview and Transcript tabs can all stay open at once; opening a
  file path from the timeline (file_edit steps, Read/Write/Edit tool steps,
  changed-file chips, or Markdown links) opens the panel if closed, adds/reuses
  the Preview tab and selects that file.

## 6. HTTP API contract (read-only, GET only)

All routes are session-scoped and only accept `GET`; other methods return
`405 { error: "method not allowed", code: "METHOD_NOT_ALLOWED" }`. Error bodies
use the server's existing JSON shape `{ error: "<English sentence>", code }`.
No CORS headers are added (`Access-Control-Allow-Origin` is absent). Sessions
are looked up from `sessions.json`; the project directory is taken from
`projects.json` for that session's `projectId`, never from the query.

### 6.1 `GET /api/sessions/:id/file?path=<rel>[&ignored=1]`

Read one UTF-8 text file inside the project directory. The optional `ignored`
flag must be absent, `0` (default) or `1`; any other value is
`400 INVALID_IGNORED` (`The "ignored" parameter must be 0 or 1.`). By default
a path ignored by `.gitignore` (the requested path or its realpath target) is
refused with `403 IGNORED_FILE`; `ignored=1` explicitly allows reading it.
The path/realpath checks run first, and the 1 MiB / binary / UTF-8 checks still
apply to ignored paths allowed via `ignored=1`.

| Status | `code` | When |
| --- | --- | --- |
| 200 | — | `{ path, size, content, truncated: false, lineCount, encoding: "utf-8", binary: false, crlf }` |
| 400 | `INVALID_PATH` | missing/blank path, NUL/control characters, absolute (`/x`, `C:\x`, `C:/x`), drive-relative (`C:x`), UNC (`\\server\share`, `//server/share`), `..`/`.`/empty segments, `:` anywhere, encoded separators/dots (`%2e`, `%2f`, `%5c` — including double-encoded), path too long |
| 400 | `INVALID_IGNORED` | the `ignored` query parameter is present and not `0` or `1` |
| 400 | `IS_DIRECTORY` | the path resolves to a directory (not ignored) |
| 403 | `OUTSIDE_PROJECT` | lexical escape or symlink/junction pointing outside the project root (after `realpath`) |
| 403 | `IGNORED_FILE` | the path (or the realpath target) is ignored by `.gitignore` and `ignored=1` was not given; body adds `{ path }`; never includes content |
| 404 | `PATH_NOT_FOUND` | file does not exist / is not a regular file |
| 404 | `SESSION_NOT_FOUND` | session id does not exist |
| 404 | `PROJECT_NOT_FOUND` / `PROJECT_DIR_MISSING` | the session's project record/directory is missing |
| 413 | `FILE_TOO_LARGE` | `size > 1 MiB`; body adds `{ path, size, limit: 1048576 }`; never includes content |
| 415 | `BINARY_FILE` | NUL byte in the head, common binary magic (PNG/JPEG/GIF/ZIP/ELF/PDF/RIFF/PE), or invalid UTF-8; body adds `{ path, size }`; never includes content |
| 500 | `SESSION_STORE_CORRUPT` etc. | store cannot be read |

`content` is UTF-8 text with a leading BOM stripped; CRLF/CR are normalized to
LF for display (`crlf: true` reports that normalization happened).
`truncated` is always `false` in v0: files larger than 1 MiB are rejected with
413 rather than partially returned. A file of exactly 1,048,576 bytes is
allowed.

### 6.2 `GET /api/sessions/:id/files[?ignored=1]`

Bounded flat listing of the project directory:

```jsonc
{
  "sessionId": "ses_…",
  "projectId": "prj_…",
  "files": [{ "path": "src/app.js", "type": "file", "size": 1234, "changed": true, "change": "modified" }],
  "truncated": false,
  "count": 42,
  "limit": 2000,
  "maxDepth": 12,
  "changed": [{ "path": "src/app.js", "change": "modified" }]
}
```

By default the listing hides `.gitignore`-ignored files and does not descend
into ignored directories. With `?ignored=1` ignored entries are included and
carry `"ignored": true` (non-ignored entries omit the field); `.git`,
`node_modules` and the rest of the default skip list stay excluded. The
`ignored` parameter is validated like `/file`: only absent, `0` or `1`;
anything else → `400 INVALID_IGNORED`. Ignores the default skip list above,
never follows symlinks, sorts by name, caps at 2,000 files (2000 entries;
`truncated: true` when more exist) and depth 12. `changed`/`change` come from
the session's aggregated archived changes and still work for ignored entries
included via `ignored=1` (an ignored-but-changed file stays hidden by default).
Errors: 404 `SESSION_NOT_FOUND` / `PROJECT_NOT_FOUND` / `PROJECT_DIR_MISSING`,
400 `INVALID_IGNORED`, 405.

### 6.3 `GET /api/sessions/:id/changes?scope=session|turn&runId=<id>`

Parses the archived per-run artifacts only
(`<dataDir>/runs/<runId>/workspace.patch` and the run's recorded
`workspace.changed` / `filesChanged` / `outsideChanges`). It never calls git and
never reads project files. `scope` defaults to `session`; `scope=turn` requires
`runId` to be one of the session's own runs (`400 INVALID_RUN_ID` /
`404 RUN_NOT_FOUND`; invalid scope → `400 INVALID_SCOPE`).

```jsonc
{
  "sessionId": "ses_…",
  "scope": "session",           // or "turn"
  "runId": null,                // set for turn scope
  "base": "session-start",
  "manifestOnly": false,        // true for non-git hash manifests / fallback
  "patch": "diff --git …",      // concatenated per-turn archived patch text (Copy/Export patch)
  "patchTruncated": false,      // true when a patch exceeded the 4 MiB read cap
  "files": [{
    "path": "src/app.js",
    "change": "modified",       // added | modified | deleted | renamed
    "status": "modified",
    "additions": 2,
    "deletions": 1,
    "binary": false,
    "manifest": false,          // true when only hash-manifest data exists
    "hunks": [{
      "header": "@@ -1,3 +1,4 @@ function demo",
      "oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 4,
      "section": "function demo",
      "lines": [{ "type": "add", "oldNo": null, "newNo": 2, "text": "new line" }]
    }],
    "raw": "diff --git …",      // raw section for "Show raw patch"
    "sha256Before": "…", "sha256After": "…",
    "turns": [{ "turnIndex": 1, "runId": "run_…", "change": "modified", "additions": 2, "deletions": 1, "binary": false, "manifest": false, "sha256Before": "…", "sha256After": "…" }]
  }],
  "totals": { "files": 1, "additions": 2, "deletions": 1 },
  "turns": [{ "turnIndex": 1, "runId": "run_…", "status": "succeeded", "filesChanged": [{ "path": "src/app.js", "change": "modified", "sha256Before": "…", "sha256After": "…" }], "hasPatch": true, "patchBytes": 123, "patchTruncated": false, "additions": 2, "deletions": 1, "files": ["src/app.js"] }],
  "outsideChanges": [{ "turnIndex": 1, "paths": ["../sibling.txt"], "gitChanged": false, "detail": {} }]
}
```

**Aggregation rules (`scope=session`)**:
- Files are merged by path across the session's turns. `additions`/`deletions`
  are the sum of each turn's patch line counts for that file. `change`/`status`
  is the latest turn that touched the file. `sha256Before` is the earliest
  non-null baseline hash and `sha256After` the latest. `hunks`/`raw`/`manifest`
  come from the latest turn that supplied patch text for the file; `turns`
  lists every turn that touched it. `totals` sums the aggregated files.
- Patches are parsed from `diff --git` sections (git headers, `new/deleted
  file mode`, `rename/copy from|to`, `Binary files … differ`, `GIT binary
  patch`, plain `---`/`+++` sections) and line types `add`/`del`/`context`
  with old/new line numbers and hunk ranges. `\ No newline at end of file` lines
  are ignored.
- **Non-git workspaces**: `src/workspace.js` writes a hash manifest
  (`# LOOM workspace patch manifest (non-git workspace; hash summary only)` +
  `diff --git`, `change:`, `sha256Before:`, `sha256After:`) instead of a unified
  diff. The parser detects this, sets `manifestOnly: true` and per-file
  `manifest: true`, `additions/deletions: 0`, `hunks: []`, and keeps the
  sha256 before/after for display. When a run has no `workspace.patch` file at
  all (or a file is reported only by `workspace.changed`), the same manifest
  entry is synthesized from `filesChanged` with `patch: ""` (or partial patch).
- Patch reads are capped at 4 MiB per run (`patchTruncated: true`), and response
  sizes are bounded by the archived data.

## 7. Security boundary (D9)

1. **Root**: the session's project `dir` from `projects.json` is the only root;
   the project id comes from the session record, never from the path query.
2. **Syntactic validation** (`normalizeRelativePath`, shared server/client):
   rejects empty/non-string/too-long input, NUL and control characters, POSIX
   absolute paths, Windows drive paths (`C:\`, `C:/`, `C:x`), UNC paths,
   `:` anywhere, `.`/`..`/empty segments, and percent-encoded separators/dots
   (`%2e`, `%2f`, `%5c`, including double-encoded `%252e` after one URL decode).
   Backslashes are treated as separators and normalized to `/`.
3. **Lexical confinement** then **realpath confinement**: the project root is
   `realpath`-resolved as the base; the candidate is resolved and `realpath`ed,
   and the real target must equal the root or start with `root + sep`
   (case-insensitive on Windows). Symlinks and NTFS junctions pointing outside
   are rejected with `403 OUTSIDE_PROJECT`; existing outside files are never
   opened. Listings skip symlinks. Only regular files are read.
4. **Size / encoding / binary**: max 1 MiB; UTF-8 only (fatal decode); NUL and
   binary magic rejected; no execute, no writes, no directory recursion beyond
   the bounded listing.
5. **`.gitignore` (F4-02)**: `/file` and `/files` share the same matcher
   (`src/gitignore.js`): ignored paths are denied (`403 IGNORED_FILE`) and
   hidden from the listing by default; only an explicit `ignored=1` opt-in
   (the UI's Show ignored switch) exposes them. Ignored files are never read
   before the deny decision, and the deny decision checks both the requested
   path and its realpath target so an in-project symlink cannot reach an
   ignored file. The lexical/realpath confinement, 1 MiB cap, binary/UTF-8
   checks run in the same order and remain in force for `ignored=1` reads.
6. **Diff data**: only server-owned archived run artifacts are read; paths
   inside patches are display data only.
7. **No leak**: errors never include file content or paths outside the project;
   outside-changed paths are listed as recorded facts, not read.
8. **Local trust model unchanged**: `127.0.0.1`, no auth, no CORS headers, GET
   only. The viewer shows files as requested and does not redact them
   (transcript redaction is separate).

Documented residual limits: symlinks are never followed in listings (files
reachable only through an in-project symlink are not listed, but can still be
opened by explicit path if the realpath stays inside); non-git cumulative
`+N −M` sums per-turn line counts rather than re-diffing the original baseline
(LOOM never keeps baseline file contents); patch display is read up to 4 MiB per
run; text preview is rendered up to 5,000 lines in the DOM (the full file is
still on disk; the API cap is 1 MiB).

## 8. Out of scope (v0 / D15)

No file editing or saving, no terminal, no inline review comments, no syntax highlighting, no image/SVG/PDF rendering, no live git calls, no tree view or gitignore-dimming outside the Show ignored toggle (only the flat Files listing hides ignored entries), no drag-reorder of tabs, no full-text search in diffs. The
left rail / board / subagent view (slices 3 and 5) are not part of this slice;
the data model, event vocabulary and persistence are unchanged (panel memory is
browser `localStorage` only).

## 9. Tests and evidence

- `test/right-panel-api.test.js`: file read, BOM/CRLF, empty, exact 1 MiB pass /
  1 MiB+1 → 413, binary/NUL/PNG/invalid UTF-8 → 415, 404/400/405, traversal
  matrix (`../`, `..\`, encoded `%2e%2e`, double-encoded, absolute POSIX/Windows,
  UNC, drive-relative, NUL, colon, dot segments), symlink/junction escape → 403,
  in-project symlink allowed, files listing bounds/ignored dirs/changed
  annotations, `.gitignore` default hide + `ignored=1` marking + `403
  IGNORED_FILE` / allowed-with-flag / traversal-still-rejected / 1 MiB+binary
  checks on ignored paths / symlink-to-ignored / `INVALID_IGNORED` matrix
  (F4-02), changes session/turn scope, unified diff parsing (multi-hunk,
  rename, delete, binary, manifest, fallback, multi-turn aggregation).
- `test/gitignore.test.js`: parser/matcher unit tests (comments, `!` negation,
  directory-only, leading/inner anchoring, `*`/`?`/`**`, parent-excluded
  non-re-inclusion, nested `.gitignore` scoping and override).
- `test/right-panel-model.test.js`: width clamp 360–480, default closed,
  viewport mode boundary at 960/959, live-resize `effectiveInlineWidth`, F4-01
  `shouldFetchFileView` cache state machine (placeholder/error never auto-refetch,
  explicit force retries once, loading in-flight guard), `showIgnored` default/
  normalization/persistence (F4-02), state normalization, per-session storage
  (open/width/tab/file/diff scope), tab operations, diff row and line row
  builders, path matrix, Markdown frontmatter/image placeholder/escaping/link
  routing, copy strings.
- `test/right-panel-ui.test.js` + `test/ui-static.test.js`: markup, ARIA,
  copy (incl. Show ignored toggle, ignored badge, IGNORED_FILE copy), CSS
  tokens/drawer/ignored row styles, JS wiring (cache guard, `ignored=1`,
  resize → `rpApplyLayout`), timeline file links, transcript tab reuse,
  API/server routes, docs pointers.
- `experiments/shell/right-panel/`: reproducible demo server (synthetic
  session + temp project, no real Claude/Codex calls), screenshots at 1280×800
  and 960×640 (plus 1440×900 and 640×427 spot checks) for default-closed,
  Files (default vs Show ignored), Diff (line-level highlight), Preview
  (Markdown rendered + Source), Transcript, narrow drawer, binary/too-large
  placeholders, stable non-image binary placeholder with `/file` request count
  (F4-01), ignored-file deny/allow (F4-02), and live resize clamp/metrics
  (panel width 360–480, no horizontal overflow, composer not obscured).
