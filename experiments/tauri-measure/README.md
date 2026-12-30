# Tauri 2 measurement shell (D13–D14)

Measurement-only thin Tauri 2 shell around the existing BATON Web UI + Node
sidecar. **Not product code** and not imported by the Node kernel. See
`docs/architecture/tauri-measure.md` for results and `docs/experience.md` for
the performance budget.

## What it does

`src-tauri/src/main.rs`:

1. picks a free localhost port, spawns `node <repo>/bin/baton.js serve --provider scripted --port <port> --host 127.0.0.1 --data-dir %TEMP%/baton-tauri-measure-data`
2. waits for the port, opens a Tauri window (WebView2) at `http://127.0.0.1:<port>/`
3. kills the sidecar on window destroy / app exit
4. writes a ready marker (`--ready-file`) on WebView2 page-load Finished for cold-start timing

Env: `BATON_REPO_DIR` (default: walk up from exe / compile-time repo path), `BATON_TAURI_SCRIPT` (optional scripted script forwarded to `serve --script`), `BATON_TAURI_CDP_PORT` (optional; enables WebView2 remote debugging for the latency probe only).

## Build & measure

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd experiments/tauri-measure/src-tauri && cargo build --release && cd ..
node experiments/tauri-measure/measure.mjs --phase all --runs 20 --idle-seconds 60
```

Build output: `src-tauri/target/release/baton-tauri-measure.exe` (~6.9 MB; portable exe, no NSIS installer, `bundle.active=false`). `target/`, `release/`, `measure-temp/` are gitignored; build artifacts are not committed.

## Files

- `src-tauri/` — Rust shell (`Cargo.toml`, `Cargo.lock`, `build.rs`, `tauri.conf.json`, `src/main.rs`, `icons/`, `gen/` generated schemas ignored)
- `dist/index.html` — placeholder frontendDist asset (the window loads the sidecar URL at runtime)
- `measure.mjs` — cold-start (20x), idle RSS/CPU (60s), package-size, 1k-event latency (CDP) harness
- `results.json`, `event-latency-samples.json` — measured data
- `measure-temp/` — ignored temp ready markers / scripts

> 口径注（2026-12-29，qa 终验）：`measure.mjs` 的空闲内存是各进程 `WorkingSetSize` 直接相加（含跨进程重复计入的共享页，不作预算口径）。预算对照请用 `docs/architecture/tauri-measure.md` 的私有工作集 / 私有提交双口径（qa 同机交叉实测 113.3 MB / 188.9 MB，均在 300 MB 内）。
