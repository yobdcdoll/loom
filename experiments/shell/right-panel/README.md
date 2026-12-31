# Visibility slice 4 — right tool panel (issue #8)

Date: 2026-12-31 · Worker branch: `yobdcdoll/loom-slice4` · Feature branch target:
`feat/right-tool-panel`.

Everything here is generated from a **deterministic synthetic fixture**
(`demo-server.mjs`: one succeeded turn with a message, thinking-free process
steps including `Read` / file edit / command, a workspace change and an archived
unified `workspace.patch`, against a temporary project directory containing
Markdown, JS, PNG binary, >1 MiB and symlink-escape files). **No real Claude or
Codex calls were made.** The demo server is the real `createWebServer` + real
public assets; the browser is driven by the local `agent-browser` CLI.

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
| `ui-metrics.json` | Measured rects, widths, overflow, resize clamps, interaction facts and page/console error capture. |

## Measured results (from `ui-metrics.json`)

- **Default closed**: `right-panel.hidden === true` and toggle `aria-expanded="false"` at 1280×800 and 960×640; `localStorage` has no entry for the session until interaction.
- **Width**: default 400 at 1280×800 and 1440×900; 360 at 960×640 (center-min clamp: center 328 px); drawer 420 = `min(420px, 92vw)` at 640×427. Keyboard `End`=480 / `Home`=360; synthetic pointer drag far beyond either side clamps to 480 / 360.
- **No horizontal overflow**: `docHorizontalOverflowPx === 0` at 1280×800, 960×640, 1440×900, 640×427; `centerHorizontalOverflowPx` and `panelHorizontalOverflowPx` 0.
- **Composer not obscured (inline)**: `composerOverlappedByPanel === false` and composer visible at 1280×800 and 960×640 (1280: center 608 px, composer 632 px outer column; 960: center 328 px, composer 296 px).
- **Narrow drawer**: 640×427 → `isDrawer: true`, scrim visible, center stays 640 px wide (not squeezed), panel anchored right (left 220, right 640); scrim click and `Esc` both close it.
- **Diff**: 3 files (`assets/arch.png` Binary / `docs/new.md` +5 −0 / `src/app.js` +3 −2); expanded file has 1 hunk header, 3 add rows, 2 del rows, 4 context rows; raw patch hidden by default; `Open in Preview` and `Show raw patch` present.
- **Markdown preview**: `h1` `Right Panel Demo`, table + code block rendered, 0 `<img>` nodes, `Image not shown in preview: assets/arch.png` text, `<script>` payload escaped (no script nodes).
- **Errors**: too-large shows the 1 MiB copy; `escape-link/secret.txt` (junction/symlink outside project) shows `This path points outside the project directory.` and never leaks the outside sentinel; no page errors or console errors were logged.
- **Timeline integration**: clicking the `src/app.js` file path in the turn process opens the right panel on Preview with `src/app.js`; the per-turn `View diff` opens `Changes in Turn 1`.
- **Transcript**: iframe has empty `sandbox`, `srcdoc` contains no `<script>` and no external resources, includes the session title and slice-2 note.

Note: the default theme is dark; the panel CSS uses only the shared dark/light theme tokens (`--bg-*`, `--border*`, `--text*`, `--diff-*`, `--accent*`), checked by `test/right-panel-ui.test.js` (no new hex palette in the right-panel section).
