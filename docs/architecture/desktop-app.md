# LOOM Windows desktop app (portable build: Tauri 2 thin shell + Node sidecar)

Date: 2026-12-31 | Branch: `feat/desktop` | Implementation: `desktop/src-tauri` (crate `loom-desktop`, Tauri 2, identifier `com.loom.desktop`)
Delivery form: **portable local app** (`desktop/dist-portable/LOOM/`, double-click `LOOM.exe` to launch; no installer is built or delivered).  
Evidence directory: `experiments/shell/desktop/` (`evidence/` holds raw results, see `experiments/shell/desktop/README.md` for reruns); measurement framing follows `docs/experience.md` "Desktop performance principles and budgets".

## 1. Deliverables and quick start

### 1.1 Portable directory (the only delivery form, not checked in)

```
desktop/dist-portable/LOOM/          (total 145.5 MB (152,544,341 B; `du -sh` 162M))
  LOOM.exe                           double-click to launch; 9.1 MB (9,531,392 B)
  LOOM.ico                           shortcut icon (the exe also embeds the same icon)
  README.txt                         portable build notes (launch/environment/data directory/removal)
  app/                               46.3 MB (48,537,167 B)
    bin/loom.js, src/ (including Web UI, Geist fonts OFL), package.json, package-lock.json, README.md, OFL.txt
    node_modules/                    45.5 MB (production dependencies only; excludes the 314 MB optional platform package)
  node/                              89.7 MB (94,102,257 B)
    node.exe                         Node.js v24.22.3 (MIT)
    LICENSE                          Node.js v24.22.3 LICENSE (MIT, 157,609 B)
```

- **Launch**: double-click `LOOM.exe` (or run from the command line). Window title/app name `LOOM`, default 1280×800, minimum 960×640; no menu.
- **Can be copied to any directory**: resource resolution is relative to the exe itself (sibling directories `app/`, `node/`), independent of the repo or build machine absolute paths; measured copying to a path containing spaces and Chinese characters `…\portable relocation test dir\LOOM portable build\` launches normally (see §5.2).
- **Does not write to the portable directory**: all runtime data lives in the data directory `<home>/.loom` (Windows: `%USERPROFILE%\.loom`), so the portable directory can be placed read-only.
- **Portable uninstall**: first close the LOOM window (this terminates node and its child processes), then delete the `LOOM` folder directly; to also clear records/config, delete `%USERPROFILE%\.loom`. Writes no registry entries, creates no shortcuts (users can create their own shortcut pointing to `LOOM.exe`; `LOOM.ico` is available).
- **NSIS installer (optional later, not built/delivered this time)**: `desktop/src-tauri/tauri.conf.json`'s `bundle` config (`targets: ["nsis"]`, `webviewInstallMode: downloadBootstrapper`, `installMode: currentUser`) and `node scripts/build-desktop.mjs --installer` are kept as backup; the default `node scripts/build-desktop.mjs` only produces the portable directory (`tauri build --no-bundle`) and does not trigger NSIS downloads/packaging. An earlier intermediate build once produced an installer (29.16 MiB, test-installed to `%LOCALAPPDATA%\LOOM`), which was uninstalled with `uninstall.exe /S` and verified that the directory/Start Menu/desktop shortcut/HKCU Uninstall registry entry were all cleared (`evidence/uninstall-test-install.json`); there is currently no LOOM install residue on the system.

### 1.2 Build commands and timing

Prerequisites: Node ≥ 24, Rust 1.101 + MSVC BuildTools, WebView2 Runtime (at runtime). `@tauri-apps/cli` 2.13.1 is a devDependency in `package.json` (`npm install` once; the build script does not depend on a global install, and tests do not depend on the build).

```bash
npm install                                   # dev machine first time only (installs @tauri-apps/cli)
node scripts/build-desktop.mjs --clean       # cold build: delete desktop/dist, desktop/dist-portable, desktop/src-tauri/target, then build from scratch
node scripts/build-desktop.mjs               # warm build: re-stage + incremental compile + assemble portable directory
node scripts/build-desktop.mjs --skip-tauri  # only prepare desktop/dist/{app,node}
node scripts/build-desktop.mjs --installer   # optional, later: build NSIS installer (not executed/delivered this time)
```

Measured (this machine Ryzen 7 9800X3D / 32 GB / Windows 11 10.0.26300; cargo via rsproxy mirror):

| Stage | Cold build (`--clean`) | Warm build (rerun without changes) |
|---|---|---|
| Total | **54.6 s** | **21.5 s** |
| of which Cargo/tauri build | 46.5 s | 14.1 s |
| stage app (`npm ci --omit=dev --omit=optional`) + node copy | ~4.5 s + 0.2 s | 4.7 s |
| assemble portable directory | 2.3 s | 2.6 s |

Build timing details are in `experiments/shell/desktop/evidence/build-timing.txt`. The clean build succeeded on the first try (acceptance a, see §5).  
Note: Node's Windows MSI install directory does not include a `LICENSE` file (`C:\Program Files\nodejs\LICENSE` does not exist); the build script first copies the local `LICENSE`, then falls back to the repo's bundled `desktop/licenses/NODE_LICENSE.txt` (the original MIT LICENSE text from the nodejs/node `v24.22.3` tag), and only then tries to download online.

## 2. Runtime architecture (thin shell only manages lifecycle)

`desktop/src-tauri/src/main.rs` (about 800 lines of Rust, no business logic):

1. **Single instance**: `tauri-plugin-single-instance` (named mutex by identifier `com.loom.desktop`). A second double-click only focuses the existing window and exits immediately (measured 20–21 ms exit), without starting another node sidecar; the plugin completes the check before Tauri `setup`, so the second instance spawns no process.
2. **Clean up previous leftovers**: read `%TEMP%\loom-desktop.pid` (JSON: `pid`, `sidecar_pid`, `port`, `started_at`, `data_dir`). If the recorded shell process is still alive and its image name is `LOOM.exe`/`loom-desktop.exe`, `taskkill /T /F` cleans the whole tree; if the shell is gone but a recorded `node.exe` exists whose command line contains `loom.js` + `serve`, clean up that leftover sidecar too. Measured: after force-killing the shell, restarting cleans up the leftover sidecar (`evidence/stale-cleanup.json`).
3. **Resolve resources**: find `app/bin/loom.js` and `node/node.exe` relative to the exe (`resource_dir`, exe directory, `resources/`, etc. candidates; no repo absolute paths; compile-time `../dist` in `desktop/src-tauri` is only a dev fallback). If missing/incomplete, enter the error window.
4. **Pick port + spawn sidecar**: `TcpListener::bind("127.0.0.1:0")` picks a free port, then `Command::new(<resources>/node/node.exe).arg(<resources>/app/bin/loom.js).args(["serve","--port",p,"--host","127.0.0.1","--data-dir", dataDir])`; `cwd` = resource `app/` directory; `shell:false` (spawn directly, no shell / `.cmd`); `CREATE_NO_WINDOW`; stdout/stderr appended to `<dataDir>/desktop.log` (no console window).
5. **`.env` injection**: if `<dataDir>/.env` exists, parse it (`KEY=VALUE`, `export ` prefix, `#` comments, strip single/double quotes, skip empty values, override inherited env) and inject into the child process env; **only the number of keys is written to desktop.log, never any value**. The desktop build does not read the repo-root `.env` (the `start-loom` web version still reads the repo root / `~/.loom/.env` per its original logic).
6. **Readiness check**: poll `GET /api/health` (hand-written `TcpStream` HTTP, 200 + `{"ok":true}`); default timeout 20 s (configurable via `LOOM_DESKTOP_HEALTH_TIMEOUT_MS`), also detect early child exit; on failure clean the child and show the error window.
7. **Window**: system WebView2 opens `http://127.0.0.1:<port>/` (the existing LOOM Web UI is used as-is, interaction unchanged).
8. **Exit cleanup**: any of window `CloseRequested` / `ExitRequested` / `Exit` triggers `taskkill /T /F /PID <sidecar pid>` to kill the whole process tree (node + conhost + claude and descendants), `child.wait()` reaps and deletes the pid file (idempotent, runs only once). If a task is running when the window is closed, it terminates with the process tree, with no extra confirmation.
9. **Error display (no white screen)**: missing resources, data directory cannot be created, node launch failure, sidecar early exit, health check timeout, window creation failure all show "LOOM failed to start" + the specific error text + log location in `frontend/index.html` (embedded LOOM dark error page), and write `desktop.log` / `--ready-file` `{ready:false,error}` (screenshot `evidence/07-error-window.png`).
10. **Folder picker command (for "Add project → Choose folder…")**: register `tauri-plugin-dialog` + app command `pick_directory(initial_dir: Option<String>) -> Option<String>` (`blocking_pick_folder()`, cancel returns `null`), and generate the `allow-pick-directory` permission in `build.rs`, with `capabilities/default.json` allowing `remote.urls: ["http://127.0.0.1:*", "http://localhost:*"]` for the `main` window. The frontend inside the Tauri WebView can call directly:
    ```js
    await window.__TAURI_INTERNALS__.invoke("pick_directory", { initialDir })
    ```
    `__TAURI_INTERNALS__` is injected by default on external localhost pages, no `withGlobalTauri` needed. Measured on the portable build: the native "Choose folder" dialog pops up, selecting `D:\workspace\loom\fixtures\py-slugify` returns the same path, cancel (Esc/WM_CLOSE) returns `null`, calls and results are written to `desktop.log`.
11. **Measurement hooks (off by default)**: `--ready-file <path>` (on page `PageLoadEvent::Finished` writes `readyEpochMs`/`sinceMainStartMs`/`sidecarReadyMs`/`exePid`/`sidecarPid`/`port`/`dataDir`); the `LOOM_DESKTOP_CDP_PORT` env var attaches WebView2 `--remote-debugging-port` (for CDP measurement/automation only). Test env overrides: `LOOM_DESKTOP_DATA_DIR`, `LOOM_DESKTOP_RESOURCES_DIR`, `LOOM_DESKTOP_APP_DIR`, `LOOM_DESKTOP_NODE_EXE`, `LOOM_DESKTOP_PID_FILE`, `LOOM_DESKTOP_HEALTH_TIMEOUT_MS`.

**Data directory**: default `%USERPROFILE%\.loom`, containing `projects.json`, `sessions/`, `runs/<runId>/` (events/meta/patch/diff…), `settings.json`, `desktop.log`, optional `.env`. The settings page "Open directory" still opens that data directory via the node server.

**Relationship to the web version**: `start-loom.cmd` / `start-loom.ps1` / `scripts/start-loom.mjs` are unchanged and can still launch the web version independently (repo-root `.env` priority unchanged); the desktop build just puts the same `bin/loom.js serve` + Web UI into a Tauri shell and runs it with the bundled node.

## 3. Resource packaging, sidecar trimming, and licensing

- **app resources** (`desktop/dist/app/`): `bin/loom.js`, `src/` (including all `src/web/public` frontend and Geist fonts + `OFL.txt`), `package.json`, `package-lock.json`, `README.md`, `OFL.txt`. `node_modules` is installed with `npm ci --omit=dev --omit=optional --ignore-scripts`, 107 packages, **45.5 MB** (the biggest parts are `@anthropic-ai/claude-agent-sdk` 5.6 MB + `@anthropic-ai/sdk` 30 MB and peer deps).
- **Trimmed optional platform package**: one of `@anthropic-ai/claude-agent-sdk`'s optionalDependencies, `@anthropic-ai/claude-agent-sdk-win32-x64`, ships `claude.exe` (**314 MB** in the repo-root `node_modules`). With the default `--omit=optional` it does not enter the desktop package (the build script asserts the package is absent).
- **Measured after trimming (can it start the local claude.exe)**:
  - `detect()` via `src/agents/win-spawn.js` resolves the locally installed Claude Code: `C:\Users\rose\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`, version `2.1.357`, `available:true`.
  - `supportedModels()`: the original `listModels()` called SDK `query()` without passing `pathToClaudeCodeExecutable`/`spawnClaudeCodeProcess`, so after trimming it would fall back to the static model list because it cannot find the bundled binary. Fixed `listModels()` in `src/agents/claude-sdk.js`: resolve the local claude entry and pass the same `pathToClaudeCodeExecutable` + `spawnClaudeCodeProcess` as `runSession()` (clean up child process on exit). Measured after trimming, `listModels()` returns `source:'sdk'`, **41 models** (consistent with the full install), with new unit tests.
  - **Real small task**: completed the `fixtures/py-slugify` task via real Claude Code inside the portable desktop app and produced diff/patch (§4.3, §5c) — **trimming is viable, no need to fall back to including the 314 MB platform package**. The desktop package does not carry `claude.exe`; the target machine needs Claude Code installed and logged in (same as the web version).
- **Node runtime**: `node/node.exe` (v24.22.3, 89.6 MB) + `node/LICENSE` (MIT). Does not bundle npm/corepack.
- **Licensing**:
  - Node.js: MIT, bundled with the full `LICENSE`.
  - Geist / Geist Mono fonts: SIL OFL 1.1, bundled as `app/src/web/public/OFL.txt` and `app/OFL.txt` (same link as the settings page "About").
  - `@anthropic-ai/claude-agent-sdk`: 0.3.358, license in the package's `README.md` (`SEE LICENSE IN README.md`), bundled at `app/node_modules/@anthropic-ai/claude-agent-sdk/`; `@anthropic-ai/sdk` / `@modelcontextprotocol/sdk` and other production dependencies are bundled as-is.
  - **Claude Code CLI is not bundled**: installed/logged in by the user, using its own license and config.
  - WebView2: built into Windows 11; Windows 10 needs Microsoft Edge WebView2 Runtime installed (a system component, not bundled).
- **Not packaged**: `fixtures/`, `test/`, `docs/`, `.env` (real credentials), the optional platform package in `node_modules` and the `@tauri-apps/cli` devDependency, local data.

## 4. Measured data (against `docs/experience.md` budgets)

Machine: Windows 11 Home China 10.0.26300, Ryzen 7 9800X3D (16 logical cores), 32 GB, WebView2 159.0.4402.78, Node v24.22.3, Claude Code 2.1.357; tested exe = portable `desktop/dist-portable/LOOM/LOOM.exe` (sha256 `ffa650100eaf3ea1076ab3628ad41d16583ea623a356a22cee3196d196dac551`). All measurements isolate the data directory with `LOOM_DESKTOP_DATA_DIR` (the default is still `%USERPROFILE%\.loom`, and the default path was verified separately).

### 4.1 Cold start (20 runs)

Framing: launch `LOOM.exe` (inheriting minimal env + CDP port) → ① `readyMs` = `readyEpochMs` written by the shell at WebView2 `PageLoadEvent::Finished` minus the harness spawn time; ② `interactiveMs` = the time when the harness confirms via CDP polling that the page is `complete` and the first-screen interactive element (empty-state "Add project" / new-session composer / add-project dialog input) has non-zero dimensions. Each run closes the window and confirms the sidecar process exited and the pid file was deleted before starting the next (all 20 `cleanupOk=true`).

| Metric | n | min | median | mean | P90 | max |
|---|---|---|---|---|---|---|
| `readyMs` (spawn → shell writes ready marker, WebView2 `PageLoadEvent::Finished`) | 20 | 519 ms | **526.5 ms** | 528.1 ms | **536.1 ms** | 539 ms |
| `interactiveMs` (spawn → CDP confirms first-screen clickable element visible) | 20 | 850 ms | **870.5 ms** | 877.8 ms | **907.2 ms** | 915 ms |
| Shell-internal `sinceMainStartMs` (main → ready, excluding process creation) | 20 | 511 ms | 517.5 ms | 520.0 ms | 528 ms | 532 ms |
| Sidecar ready (spawn → `/api/health` passes) | 20 | 302 ms | 307.5 ms | 306.2 ms | 309 ms | 309 ms |

All 20 `cleanupOk=true` (after closing the window the sidecar exits and the pid file is deleted); per-run records in `evidence/cold-start.json`.

- `experience.md` budget: cold start ≤ **1.5 s** (20-run median and P90). **Within budget**: ready median 526.5 ms / P90 536.1 ms; even under the "first-screen interactive" framing including CDP polling latency, median 870.5 ms / P90 907.2 ms, all within budget. Sidecar ready ~307.5 ms.
- Note: CDP polling confirmation is about 300 ms later than a real user's first click (WebSocket connect + `Runtime.evaluate` round trip); `readyMs` already includes process creation + node sidecar start + page load. First-screen screenshot `evidence/01-app-ready.png`.

### 4.2 Idle memory and CPU (60 s final build + 5-minute extension)

Framing (consistent with `docs/experience.md` "idle memory framing"): no sessions, window visible, stationary sampling (60 s round for the final build; an additional 5-minute extension round), sampling every 5 s the whole app process tree (`LOOM.exe` + its child node sidecar + conhost + WebView2 browser/renderer/GPU/utility processes + `vctip.exe` and other resident helpers, excluding external agent processes) per-PID **private working set** (`Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`, the same kind of framing as Task Manager "Memory") and **private commit** (`Get-Process.PrivateMemorySize64`), then summed; **not** summing `WorkingSetSize` (would double-count shared pages).

| Round / framing | Sampling window | n | min | median | mean | P90 | max |
|---|---|---|---|---|---|---|---|
| **60 s idle (final build)** app process tree private working set | 10–55 s | 10 | 126.2 MB | **128.0 MB** | 127.5 MB | **128.4 MB** | 128.4 MB |
| **60 s idle (final build)** app process tree private commit | 10–55 s | 10 | 204.4 MB | **206.5 MB** | 205.8 MB | **206.9 MB** | 206.9 MB |
| 5-minute extension (earlier build, same shell/same sidecar/same resources) private working set | 10–296 s | 58 | 125.5 MB | **130.8 MB** | 130.7 MB | **132.2 MB** | 133.6 MB |
| 5-minute extension (earlier build) private commit | 10–296 s | 58 | 204.7 MB | **216.8 MB** | 218.0 MB | **222.4 MB** | 256.5 MB |

- 60 s round (final build, `evidence/idle-memory.json`): at 55.3 s idle the snapshot private working set is 128.0 MB / private commit 206.3 MB; stable throughout (126.2–128.4 MB). CPU (10.2–55.3 s, 45.1 s window) tree total 63 ms → 0.14% single core / 0.01% whole machine (16 logical cores). Exits 248 ms after closing the window (exit 0), sidecar exits, pid file deleted.
- 5-minute extension round (`evidence/idle-memory-300s.json`): 60 samples in a 300 s window; within 300 s private working set 125.5–133.6 MB, private commit 204.7–256.5 MB, no growth trend; CPU (285.6 s window) tree total 1250 ms → 0.44% single core / 0.03% whole machine. At the end of that sampling round the measurement script force-ended it (the harness's window-close call missed, a measurement-script-side issue, not representing app cleanup; cleanup conclusions are based on the 60 s round + 20 cold starts + real task + relocation).
- `experience.md` budget: idle ≥ 5 minutes, private working set median and P90 both ≤ **300 MB**, also report private commit; no-session CPU idle < **1%**. **Within budget** (both the 60 s final build and the 5-minute extension round are far below budget): private working set median 128.0 MB / P90 128.4 MB; private commit median 206.5 MB / P90 206.9 MB; CPU 0.14% single core / 0.01% whole machine (16 logical cores; 10.2–55.3 s window). 60 s snapshot: private working set 128.0 MB, private commit 206.3 MB. 5-minute extension round: private working set median 130.8 MB / P90 132.2 MB, private commit median 216.8 MB / P90 222.4 MB, CPU 0.44% single core / 0.03% whole machine (285.6 s window).
- Process composition (last sample): WebView2×6 private working set 93.9 MB / private commit 164.5 MB; node sidecar×1 29.5 MB / 36.0 MB; LOOM.exe 3.2 MB / 4.2 MB; conhost 0.8 MB / 1.2 MB (total 128.0 MB / 206.3 MB, last sample of the 60 s round).

### 4.3 Real task (Claude Code) and peak memory

Driving the real UI inside the portable desktop app with CDP (`evidence/02-project-added.png` → `03-new-session-goal.png` → `04-real-task-running.png` → `05-real-task-completed.png` → `06-real-task-diff.png`):

- Project: a copy of `fixtures/py-slugify` (`experiments/shell/desktop/work/task/fixture/py-slugify`); goal: "Implement slugify(text) in slugify.py so the fixtures test suite passes. Only modify slugify.py, do not modify tests, do not commit."
- Result: turn 1 status **succeeded**, duration 18.5 s (UI shows the agent worked about 11 seconds, 3 commands); 1 file changed `slugify.py` (+7 −1), the agent self-reports all 7 tests passed (not independently verified by LOOM). runId `run_20261231034856_f299e243`; session turns records match.
- diff/patch: `workspace.changed` includes `slugify.py`; patch 504 B saved as `evidence/real-task.patch`; after clicking the session header "Export patch", WebView2 actually downloaded `loom-run_20261231034856_f299e243.patch` to the user's Downloads (byte-identical to `/api/runs/:id/patch`, copied as `evidence/real-task-downloaded.patch`), and also wrote the operation record `export_patch` (`files:[slugify.py modified]`, patchSha256); the operation record includes `export_patch` (`evidence/real-task.json`).
- Peak memory (`sampler.ps1` sampling throughout at ~500 ms intervals; framing: UI process tree = app process tree minus `claude.exe` and its descendants; external agent processes counted separately): 29 samples. **UI process tree** (LOOM.exe + node sidecar + conhost + WebView2×6) private working set peak **163.6 MB** (private commit peak **316.0 MB**, occurring in the later part of the task around 7.6 s): of which WebView2 118.9 MB, node 40.5 MB, LOOM.exe 3.3 MB, conhost 0.9 MB. External agent process (claude.exe + its child processes) private working set peak **70.0 MB** (private commit 291.9 MB). Whole app+agent process tree (including the agent) private working set peak 226.6 MB / private commit 580.8 MB. Per-sample series in `evidence/real-task-memory.json`.
- `experience.md` budget: single session in progress UI process tree private working set peak ≤ **800 MB** (external agent processes counted separately). **Within budget**: 163.6 MB is only 20% of the budget. Even including the external agent in the total (226.6 MB), it is far below 800 MB.
- Note: the real task was executed by the locally installed and logged-in Claude Code (LOOM does not call the model); test results are self-reported by the agent, not independently verified by LOOM.

### 4.4 Process cleanup after exit

**PASS**: after the real task ends, closing the window (`CloseMainWindow`) exits within 251 ms (exit code 0), the sidecar process tree is terminated by `taskkill /T /F`, the pid file is deleted; the 3 tracked PIDs (shell 13932, sidecar 24656, claude 27176) do not exist in `tasklist`, targeted scan for node (loom.js serve with this run's data/project directory) 0 matches, leftover claude 0 matches. All 20 cold starts and relocation runs were cleaned up equally well (`close.sidecarAliveAfter=false`, `pidFileExistsAfter=false`); the force-kill-shell leftover scenario is cleaned up automatically on next start (`stale-cleanup.json`, `staleCleaned=true`). `evidence/task-exit-cleanup.txt` holds the full `tasklist` output.

- Framing note: the machine is also running the user's Orca/other Claude sessions (`claude.exe`/`node.exe`), so leftover detection is based on the PIDs tracked for this desktop run (shell, sidecar, claude processes sampled during the task) and node processes whose command line contains this run's isolated data directory/project directory, avoiding false kills and distinguishing from other sessions. `evidence/task-exit-cleanup.txt` stores the `tasklist` entry for each tracked PID (all absent) and targeted scan results (0 matches).

## 5. Acceptance results (item by item)

| Item | Result | Evidence |
|---|---|---|
| a) Clean build succeeds on first try | **PASS**: after deleting `desktop/dist`, `desktop/dist-portable`, `desktop/src-tauri/target`, `node scripts/build-desktop.mjs --clean` succeeded on the first try, total 54.6 s (including full Cargo compile 46.5 s + assembly), output `desktop/dist-portable/LOOM/`; a subsequent rerun warm build without changes took 21.5 s | `evidence/build-timing.txt`, `evidence/build-manifest.json` |
| b) Launch exe sees LOOM UI | **PASS**: after double-clicking/launching `LOOM.exe`, the window shows the LOOM dark UI (empty state / add project); the portable directory copied to a path with spaces + Chinese characters also launches | `evidence/01-app-ready.png`, `evidence/08-portable-relocated.png`, `evidence/portable-relocation.json` |
| c) Real Claude Code small task + diff + export patch inside the desktop app | **PASS**: inside the portable desktop app, drove the real UI via CDP to add the project (`02-project-added.png`) → create a session and fill in the goal (`03-new-session-goal.png`) → real Claude Code runs (`04-real-task-running.png`, status succeeded, 18.5 s) → completed collapsed view (`05-real-task-completed.png`) → expand "Changes in this turn" showing `slugify.py` +7 −1 and unified diff (`06-real-task-diff.png`) → click "Export patch" to download `loom-run_….patch` (identical to the API patch, 504 B, `evidence/real-task.patch` / `real-task-downloaded.patch`, action `export_patch` recorded); the patch is a standard git unified diff. | `evidence/02..06-*.png`, `evidence/real-task.patch`, `evidence/real-task.json`, `evidence/real-task-memory.json` |
| d) Process cleanup after exit | **PASS**: after closing the window the shell/sidecar/agent process tree all exit (`taskkill /T /F`), pid file deleted; `tasklist` recheck found no residue from this run | `evidence/task-exit-cleanup.txt`, `evidence/cold-start.json`(20/20 cleanupOk), `evidence/portable-relocation.json` |
| e) Installer (changed to portable per boss decision) | **N/A (changed to portable delivery, no NSIS built/delivered)**; a test install from an earlier intermediate build was uninstalled with `uninstall.exe /S`: install directory `%LOCALAPPDATA%\LOOM`, desktop/Start Menu shortcuts, HKCU Uninstall registry entry all cleared (`clean:true`); currently no LOOM install traces on the system | `evidence/uninstall-test-install.json` |

Other acceptance/robustness items (not among the 5 task items but measured):
- Single instance: the second instance exits in 20 ms, focuses the existing window, and does not add a sidecar (`evidence/portable-relocation.json`).
- Startup failure error page: when the data directory points to a file, shows "LOOM failed to start" + the specific reason, no white screen (`evidence/error-window.json`, `07-error-window.png`).
- Leftover cleanup: after force-killing the shell, restarting automatically cleans up the leftover sidecar and starts a new sidecar normally (`evidence/stale-cleanup.json`).
- Folder picker command: CDP calls `pick_directory` to pop up the native dialog and returns `D:\workspace\loom\fixtures\py-slugify`; cancel returns `null`.
- Full tests: `node --test "test/*.test.js"` = 141 items / 140 pass / 1 old POSIX-only skip (including the new `test/desktop-static.test.js` 4 items and the `listModels` local-entry unit test in `claude-sdk.test.js`).

## 6. Known limitations and not-done items

- **No code signing**: the portable exe is unsigned; after downloading/copying from the network, the first run may trigger SmartScreen "Windows protected your PC"; the user must confirm manually ("More info → Run anyway"). No auto-update, no version check.
- **WebView2 prerequisite**: depends on the system WebView2 Runtime (built into Win11; if missing on Win10, install Microsoft Edge WebView2 Runtime first; the portable package does not carry a bootstrapper/offline installer).
- **Depends on local Claude Code**: the desktop package does not carry `claude.exe`; AI tasks are executed by the user's locally installed, logged-in/configured Claude Code; if not installed, the UI honestly shows unavailable and no new session can be created. `.env` only supports overrides via `<data directory>/.env` (does not read the repo `.env`).
- **No system integration for the portable build**: writes no registry, creates no Start Menu/desktop shortcuts, no tray, no protocol association, no auto-start; uninstall = delete the folder (+ optionally delete `%USERPROFILE%\.loom`).
- **Single instance is global** (by identifier): two LOOM portable copies at different paths on the same machine/session cannot run simultaneously; the second focuses the first.
- **Exit during a task**: closing the window kills the process tree directly; the task keeps no intermediate state (already persisted events and already modified files remain), no exit confirmation dialog (by design).
- **NSIS optional installer**: config and `--installer` entry kept but not built/delivered this time; `webviewInstallMode: downloadBootstrapper` requires downloading the WebView2 bootstrapper online (the old measurement is only historical reference, not part of this delivery).
- **Performance measurement scope**: single machine (9800X3D / 32GB / Win11), single sampling; 5 minutes idle; GPU/VRAM not measured, 1000-session history not measured, high DPI/multi-monitor not measured, task concurrency or long tasks not measured; task peak only ran 1 small py-slugify task.
- **Windows x64 only**: no macOS/Linux build or ARM64.
- Other: the frontend UI button for the folder picker command is wired in by another worker's Web branch (this branch provides the command/permission/contract and measured that invoke works); the web version `start-loom.cmd` behavior is unchanged.

## 7. File list

- `desktop/src-tauri/Cargo.toml` / `Cargo.lock` / `build.rs` / `tauri.conf.json` / `capabilities/default.json`
- `desktop/src-tauri/src/main.rs` (all thin shell logic)
- `desktop/src-tauri/frontend/index.html` (error page + frontendDist placeholder)
- `desktop/src-tauri/icons/*` (LOOM icon: amber rounded square + two white meridian lines, generated by `desktop/scripts/gen-icons.mjs`)
- `desktop/licenses/NODE_LICENSE.txt` (Node.js v24.22.3 MIT LICENSE original text)
- `scripts/build-desktop.mjs` (stage + `tauri build --no-bundle` + assemble `desktop/dist-portable/LOOM/`; `--installer` optional)
- `src/agents/claude-sdk.js` (`listModels()` switched to the local Claude entry + spawn hook, so the model list is available in a trimmed install too)
- `test/desktop-static.test.js`, `test/claude-sdk.test.js` (new desktop static contract and `listModels` unit tests)
- `experiments/shell/desktop/{measure.mjs,scripts/,evidence/,README.md}`
- `docs/architecture/desktop-app.md` (this file)
- `.gitignore` (added `desktop/dist/`, `desktop/dist-portable/`, `desktop/src-tauri/target/`, `desktop/src-tauri/gen/`, `experiments/shell/desktop/work/`)
