# Visibility slice 4 — right tool panel (issue #8)

Date: 2026-12-31 · Worker branch: `yobdcdoll/loom-slice4` · Feature branch target:
`feat/right-tool-panel`.

Everything here is generated from a **deterministic synthetic fixture**
(`demo-server.mjs`: one succeeded turn with a message, thinking-free process
steps including `Read` / file edit / command, a workspace change and an archived
unified `workspace.patch`, against a temporary project directory containing
Markdown, JS, PNG binary, non-image binary (`binary-nul.bin`), invalid UTF-8
(`bad-utf8.bin`), >1 MiB, symlink-escape files, a root `.gitignore`, ignored
sensitive files (`ignored-secret.env`, `*.log`, `secret/`, `sub/tmp/…`) and a
negated `keep.log`). **No real Claude or Codex calls were made.** The demo
server is the real `createWebServer` + real public assets; the browser is
driven by the local `agent-browser` CLI.

QA fix evidence (issue #8 slice 4 retest): **F4-01** non-image binary/UTF-8
placeholder settles with exactly one `/file` request and no skeleton, **F4-02**
Files default vs `Show ignored (.gitignore)` + Preview deny/allow, and **P3**
live resize clamp 1440→960→640.

## Reproduce

```bash
# 1. Screenshots + layout/behaviour metrics (starts demo-server.mjs as a child,
#    drives agent-browser at 1280×800, 960×640, 1440×900, 640×427)
node experiments/shell/right-panel/capture.mjs

# 2. Tests (API security matrix, pure model, static UI contract)
node --test test/right-panel-api.test.js test/right-panel-model.test.js test/right-panel-ui.test.js
node --test "test/*.test.js"
```

Temporary data lives under the OS temp directory and is removed when the demo
server exits.

## Files

| Path | What it is |
| --- | --- |
| `demo-server.mjs` | Evidence server: synthetic session fixture + temp project files + fake static adapter, prints `LOOM_DEMO_READY {url,…}`. |
| `capture.mjs` | Starts the demo server, drives agent-browser, asserts core layout/behaviour guarantees, writes `ui/*.png` and `ui-metrics.json`. |
| `ui/01-default-closed-1280x800.png` | Panel closed by default (D12). |
| `ui/02-files-1280x800.png` | Files tab: bounded list (`.git`/`node_modules` hidden), changed badges A/M, filter, open-by-path. |
| `ui/03-preview-markdown-1280x800.png` | Preview tab: Markdown rendered via `markdown.js`, image replaced by `Image not shown in preview: assets/arch.png`, raw HTML escaped, Rendered/Source toggle. |
| `ui/04-preview-source-1280x800.png` | Preview tab: Markdown Source mode (mono text with line numbers). |
| `ui/05-diff-highlight-1280x800.png` | Diff tab: `Changes in this session · 3 files · +8 −2`, per-file badges/stats, expanded unified diff with hunk header, line numbers and line-level add/delete highlight. |
| `ui/06-preview-binary-placeholder-1280x800.png` | Preview tab: PNG binary placeholder `Binary/image preview is not available in this version.` (no `<img>`). |
| `ui/07-preview-too-large-1280x800.png` | Preview tab: 1 MiB cap error `This file is too large to preview (max 1 MB).`. |
| `ui/08-transcript-1280x800.png` | Transcript tab: sandboxed inline preview of the slice-2 HTML endpoint + Preview transcript / Export transcript… buttons. |
| `ui/09-timeline-open-file-1280x800.png` | Timeline file path click opens the panel Preview at `src/app.js` (text viewer, no syntax highlighting). |
| `ui/10-default-closed-960x640.png` | 960×640 default closed. |
| `ui/11-files-960x640.png` | 960×640 Files tab inline (panel width capped to 360 so the center keeps ~328 px). |
| `ui/12-preview-markdown-960x640.png` | 960×640 Preview Markdown. |
| `ui/13-diff-highlight-960x640.png` | 960×640 Diff with line-level highlight. |
| `ui/14-files-1440x900.png` | 1440×900 spot check. |
| `ui/15-drawer-640x427.png` | 640×427 spot check: narrow overlay drawer (`width: min(420px, 92vw)`), scrim over center, center not squeezed. |
| `ui/16-preview-binary-nul-1280x800.png` | **F4-01**: `binary-nul.bin` (non-image extension, 415) shows a stable `Binary/image preview is not available in this version. (5 B)` placeholder — no skeleton, exactly 1 `/file` request after 2.2 s. |
| `ui/17-files-default-no-ignored-1280x800.png` | **F4-02**: default Files list (Show ignored off) — `ignored-secret.env`, `app.log`, `secret/…`, `sub/tmp/…` hidden; `keep.log` (negated) shown. |
| `ui/18-preview-ignored-refused-1280x800.png` | **F4-02**: Preview of `ignored-secret.env` while Show ignored is off → `Ignored file` / `403 IGNORED_FILE` copy + `Show ignored and reload` action, no content leaked. |
| `ui/19-files-show-ignored-1280x800.png` | **F4-02**: Files with `Show ignored (.gitignore)` checked → ignored entries listed with `IGNORED` badge. |
| `ui/20-preview-ignored-allowed-1280x800.png` | **F4-02**: ignored file previews normally once Show ignored is on (`ignored=1`). |
| `ui/21-resize-clamp-960x640.png` | **P3**: same page resized 1440 (width 480) → 960 → inline panel re-clamped to 360 immediately, no reload, no overflow. |
| `ui-metrics.json` | Measured rects, widths, overflow, resize clamps, F4-01 request counts, F4-02 lists, interaction facts and page/console error capture. |

## Measured results (from `ui-metrics.json`)

- **Default closed**: `right-panel.hidden === true` and toggle `aria-expanded="false"` at 1280×800 and 960×640; `localStorage` has no entry for the session until interaction.
- **Width**: default 400 at 1280×800 and 1440×900; 360 at 960×640 (center-min clamp: center 280 px beside the 48 px rail + sidebar; stale note: the original slice-4 capture predates the slice-3 icon rail); drawer 420 = `min(420px, 92vw)` at 640×427. Keyboard `End`=480 / `Home`=360; synthetic pointer drag far beyond either side clamps to 480 / 360.
- **No horizontal overflow**: `docHorizontalOverflowPx === 0` at 1280×800, 960×640, 1440×900, 640×427; `centerHorizontalOverflowPx` and `panelHorizontalOverflowPx` 0.
- **Composer not obscured (inline)**: `composerOverlappedByPanel === false` and composer visible at 1280×800 and 960×640.
- **Narrow drawer**: 640×427 → `isDrawer: true`, scrim visible, the drawer overlays the center (center keeps `640 - 48 = 592 px`, only the icon rail sits beside it), panel anchored right (left 220, right 640); scrim click and `Esc` both close it.
- **F4-01 (non-image binary / invalid UTF-8 preview)**: `binary-nul.bin` and `bad-utf8.bin` open on Preview → placeholder `Binary/image preview is not available in this version.` + size + path, `skeletonCount === 0`, `/file` resource entries for that path === **1** after 2.2 s / 1.6 s (buggy build: 208 requests in ~2 s with a permanent skeleton); image `assets/arch.png` placeholder stays stable with 0 `/file` requests; no console/page errors.
- **F4-02 (`.gitignore`)**: default Files list (11 entries) hides `ignored-secret.env`, `app.log`, `secret/…`, `sub/tmp/…`, shows `keep.log`, `docs/keep.md`, `.gitignore`; toggling `Show ignored (.gitignore)` lists 4 ignored entries with `IGNORED` badges (`ignored-secret.env`, `app.log`, `secret/token.txt`, `sub/tmp/cache.txt`); Preview of `ignored-secret.env` with the toggle off shows `Ignored file` error copy, 403 and zero content leak; after opt-in (toggle or `Show ignored and reload`) the file renders with its content (`fileRequests` 2 total: one 403 + one 200).
- **P3 (live resize clamp)**: 1440×900 with remembered width 480 → resize to 960×640 without reload → inline, panel width **360**, centered layout 280 px, no overflow, preferred width still stored as 480; back to 1280×800 → 480 restored; resize to 640×427 → `isDrawer: true`, width 420, no overflow; back to 1280 → inline 480.
- **Diff**: 3 files (`assets/arch.png` Binary / `docs/new.md` +5 −0 / `src/app.js` +3 −2); expanded file has 1 hunk header, 3 add rows, 2 del rows, 4 context rows; raw patch hidden by default; `Open in Preview` and `Show raw patch` present.
- **Markdown preview**: `h1` `Right Panel Demo`, table + code block rendered, 0 `<img>` nodes, `Image not shown in preview: assets/arch.png` text, `<script>` payload escaped (no script nodes).
- **Errors**: too-large shows the 1 MiB copy; `escape-link/secret.txt` (junction/symlink outside project) shows `This path points outside the project directory.` and never leaks the outside sentinel; no page errors or console errors were logged.
- **Timeline integration**: clicking the `src/app.js` file path in the turn process opens the right panel on Preview with `src/app.js`; the per-turn `View diff` opens `Changes in Turn 1`.
- **Transcript**: iframe has empty `sandbox`, `srcdoc` contains no `<script>` and no external resources, includes the session title and slice-2 note.

Note: the default theme is dark; the panel CSS uses only the shared dark/light theme tokens (`--bg-*`, `--border*`, `--text*`, `--diff-*`, `--accent*`), checked by `test/right-panel-ui.test.js` (no new hex palette in the right-panel section).
