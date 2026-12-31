# English default UI evidence (item 39)

Date: 2026-12-31 (UTC) · Branch: `feat/english-default` · Worktree: `D:\workspace\orca-workspace\loom\loom-english`

Evidence that LOOM's default documentation and UI language is English, with no
locale switcher added (Chinese remains fully supported as user content, input,
paths, Markdown, and font fallback).

## Screenshots (English default UI, 1280×800, default dark theme)

Captured with a local server started from a temporary data directory and a
demo project (`demo-project` under a temp folder, not committed):

| File | View |
| --- | --- |
| `01-project-overview-dark-1280x800.png` | Project overview / empty project state, sidebar tree, agent + permission chips, sample goals |
| `02-new-session-dark-1280x800.png` | New session page: composer placeholder, model picker, permission chip, Start button, config summary |
| `03-add-project-dialog-dark-1280x800.png` | Add project modal: "Select folder…", manual-path details, Cancel / Add project |
| `04-settings-dialog-dark-1280x800.png` | Settings dialog: theme, defaults, data directory, about |

## Smoke results

- `smoke.txt`: `node bin/loom.js --help` is English; `GET /`, `/app.js`,
  `/markdown.js`, `/styles.css` return HTTP 200 with 0 CJK lines (U+4E00–U+9FFF);
  `/api/agents` returns English permission labels and default model names for
  Claude Code and Codex.
- `start-loom-prepare-only.txt`: `start-loom.cmd --prepare-only --trial-dir
  <tmp>` prints English launcher output, English sample goals, and writes an
  English `TRIAL-TASKS.txt` (0 CJK lines).

## Reproduce

```bash
# 1) Start the local server with a throwaway data directory
node bin/loom.js serve --port 39431 --data-dir <tmp>/data
# 2) Check assets for CJK characters
for p in / /app.js /markdown.js /styles.css; do curl -s http://127.0.0.1:39431$p | grep -cP '[\x{4e00}-\x{9fff}]'; done
# 3) CLI help + launcher prepare-only
node bin/loom.js --help
start-loom.cmd --prepare-only --trial-dir <tmp>\trial
```

No generated binaries or temp data directories are committed; only this folder
and the four screenshots are added as evidence.
