# LOOM Desktop Tech Stack Options and Trade-offs (One Page)

Status: one of the D3 deliverables, options and order-of-magnitude estimates; **the shell has been decided as a Tauri 2 thin shell, core language stays TS/Node, Windows first (see §E)**; performance targets to be calibrated by D13–D14 measurements.
Date: 2026-12-29 · Author: builder (same-day addendum: included Rust-family options; recorded the boss's decision)

Premise: LOOM's final form is a high-performance desktop app; during the spike phase we only build the "local process + embeddable" backend and minimal Web UI, with no packaging or desktop shell.

## Common Premises

- The backend (agent runtime, event log, tool execution) runs as a local process; LLM calls may go to a remote API.
- The event stream is exposed through a replaceable transport (start with local HTTP + SSE, can switch to stdio/IPC).
- As long as the UI is a standard Web frontend and the backend is a local process, shell selection is a reversible two-way door — this is the reason the spike phase does not build a shell.
- The performance figures in the table below are all public order-of-magnitude experience estimates **[est.]**, not local measurements; run same-machine benchmarks before selecting.

## A. Shell and UI Options Overview

| Option | Shell + UI | Package size [est.] | Cold start [est.] | Resident memory [est.] | Main trade-offs |
|---|---|---|---|---|---|
| A1. Tauri 2 (Rust shell + system WebView) | Rust shell + Web frontend | Shell 3–10 MB; with Node sidecar another +40–90 MB; embedding Rust core about +10–20 MB | Shell 0.2–1 s; +Node sidecar 0.1–0.5 s; +Rust core < 0.1 s | WebView 80–200 MB + core 10–80 MB ≈ 100–280 MB | Requires Rust toolchain and per-platform WebView difference testing (WebKitGTK compatibility pitfalls); sidecar lifecycle/signing packaging; cross-platform CI cost |
| A2. Electron (Chromium + Node) | Chromium + Node main process | 100–200 MB | 0.5–2 s (0.3–0.8 s after optimization) | Baseline 150–300 MB, grows with renderer | Largest size and memory; but single language (TS/JS), mature packaging/auto-update/crash reporting, fastest iteration |
| A3. Cross-platform native UI (Flutter desktop / Compose Multiplatform) | Native rendering + native shell | Flutter 20–40 MB | 0.2–0.8 s | 80–150 MB | Must rewrite UI (non-Web stack) or maintain per platform; slower iteration; good performance ceiling |
| A4. PWA / local service + browser app mode | Browser renders local Web UI | 0 (backend only) | Browser open 0.5–1.5 s | Browser tab 100–200 MB + backend 40–80 MB | No tray/auto-start/system integration, limited local directory authorization; zero packaging cost, can directly wrap in an A1/A2 shell later |

## B. Rust-Family Options Comparison (boss addendum)

### B1. Tauri (Rust shell + Web frontend)
- Cold start / memory / event-stream latency [est.]: shell 0.2–1 s (0.5–1 s with cold cache); memory = WebView 80–200 MB + Rust core 10–40 MB; event stream over WebView IPC/local SSE, single event ~1–10 ms, p95 can be < 50 ms.
- Development cost and iteration speed: UI stays Web (fast hot reload, mature CSS/DevTools); backend compiles with Rust, feedback on core changes is seconds to tens of seconds (incremental compilation depends on crate size); must maintain two toolchains (Rust + frontend).
- Cross-platform packaging maturity: medium-high. Tauri 2 supports Win/macOS/Linux, signing and auto-update; Linux WebKitGTK behavioral differences and macOS notarization need real testing; small single-file size is a selling point.
- Ecosystem and debug experience: plugin ecosystem (fs/shell/tray/updater) usable but smaller than Electron; full DevTools on the UI side, Rust side relies on `tracing`/`tauri dev` logs; cross-IPC issue diagnosis requires looking at both sides.
- Team onboarding barrier: medium-high. Rust ownership/async (tokio) has a learning curve; if the frontend is already a Web stack there is no extra cost.
- Compatibility with the current spike thin interface: **compatible**. If the spike backend keeps JSON events + replaceable transport, a Rust core can be embedded directly into the Tauri shell (removing the Node sidecar), only needing to implement the same event contract.

### B2. Pure Rust Native UI (egui / iced / slint / GPUI)
- Cold start / memory / event-stream latency [est.]: all three in one process, no WebView or IPC — cold start 0.1–0.5 s (slint/iced ~0.1–0.3 s, egui 0.2–0.5 s); memory 20–120 MB (slint lowest ~20–60 MB, iced 40–120 MB, egui 50–120 MB depending on scenario); event-stream latency < 1–5 ms.
- Development cost and iteration speed: highest. All controls (diff view, step card, streaming output, Chinese IME, scroll virtualization) must be built yourself; no CSS/DevTools-style debugging; egui is immediate-mode, fast UI changes but weak complex layout/text editing; iced is Elm-like architecture with few controls; slint has a declarative UI language (note desktop licensing: GPL or commercial license, needs legal confirmation); GPUI is Zed's GPU UI framework, strong performance but fast-changing API, little documentation, small ecosystem. **Chinese IME and accessibility** are known weaknesses of frameworks like egui and need dedicated validation.
- Cross-platform packaging maturity: medium-low. cargo-bundle / cargo-packager / cargo-dist work, but signing, notarization, and installer experience are less mature than Electron/Tauri; needs own testing per platform.
- Ecosystem and debug experience: pure Rust single process, good cargo/clippy/tracing debugging; but the UI component ecosystem is small with few third-party controls, and rendering/IME issues have little reference material.
- Team onboarding barrier: high. Need both Rust and the chosen UI framework, and the frameworks themselves are evolving quickly.
- Compatibility with the current spike thin interface: **compatible**. Rust core is called directly in-process (channel), no transport overhead; event model can be implemented directly with Rust types.

### B3. Rust core/runtime + any frontend/shell
- Shape: Rust core (run state machine, event log, tool execution, LLM client), exposed as a library + JSON event contract; frontend can be Tauri WebView, Electron, native UI (FFI) or browser PWA; core can embed as a subprocess (stdio/SSE) or `napi` plugin.
- Cold start / memory / event-stream latency [est.]: core itself cold start 5–30 ms, memory 10–40 MB (tokio + reqwest + serde); end-to-end depends on the shell: +Tauri ≈ 0.3–1 s / 100–250 MB, +native UI ≈ 0.2–0.5 s / 30–120 MB, +Electron ≈ 0.5–2 s / 150–300 MB. In-process channel < 1 ms, local SSE/stdio ~1–10 ms, p95 < 50 ms.
- Development cost and iteration speed: core logic (state machine + JSON + HTTP/SSE client) is not heavy, tokio/serde/reqwest are mature; but Rust compile feedback is slower than TS. Official Rust SDK maturity for LLM/MCP is lower than TS/Python (Anthropic's official SDKs are primarily TS/Python; MCP has `rmcp`), but the LLM API is just HTTP+SSE and not heavy to hand-write.
- Cross-platform packaging maturity: core is a single static binary, easy to package; cross-platform releases can use cargo-dist; complexity lies on the shell side.
- Ecosystem and debug experience: cargo/clippy/tracing experience is first-rate; but the LLM application ecosystem (SDKs, examples, community) is mostly TS/Python, and issues require reading the HTTP layer yourself.
- Team onboarding barrier: medium-high (Rust); the team's current Rust proficiency is unknown, needs lead confirmation.
- Compatibility with the current spike thin interface: **compatible provided the contract is defined first**. If the spike's thin interface is exactly "JSON events + command/subscribe transport", a Rust core implementing the same contract can replace it; the cost is rewriting the core when moving from Node to Rust (est. 1–2 weeks, with tests and contract as guardrails). If going with Rust core, switching earlier saves more: after D4, more and more LLM/tool code will accumulate on Node.

## C. One-line Comparison (no conclusion, only decision basis)

| Dimension | Tauri (B1) | Pure Rust UI (B2) | Rust core + any shell (B3) | Electron (A2) |
|---|---|---|---|---|
| Cold start/memory ceiling | Good (WebView is the lower bound) | Best | Depends on shell | Worst |
| Development/iteration speed | Medium | Slow | Medium (core slow, UI can be fast) | Fastest |
| Packaging maturity | Medium-high | Medium-low | Core good / shell separate | Highest |
| Ecosystem and debug | Medium | Low–medium | Medium | High |
| Onboarding barrier | Medium-high | High | Medium-high | Low |

Needs boss/lead decision: **whether to decide the core language now or after D6**. If leaning toward Rust core, switching before D4 has the lowest cost (now only D1–D3 models and CLI exist); if waiting to see D6 demo data, continue with Node, with the contract document as basis for future rewrite.

## D. Performance Targets (single source of truth at `docs/experience.md`)

The values below directly align with "Desktop performance principles and budgets" in `docs/experience.md` (recommended values, pending v0 spike measurement verification); this document does not set a separate standard.

| Metric | Experience requirement | Recommended value (consistent with experience.md) | Measurement method |
|---|---|---|---|
| Cold start | Double-click to able to type a goal | Cold start ≤ 1.5 s; warm start (already resident) ≤ 0.5 s | Repeatedly start desktop shell 20 times, take median and P90 |
| Memory / resource usage | Idle doesn't consume resources, task run doesn't drag down machine | Idle resident ≤ 300 MB; during single C1 task UI process ≤ 800 MB (test/build child processes excluded); no-task CPU idle < 1% | Task Manager/process tree sampling, 5 min idle, peak during entire task |
| Operation response | Every click/keypress gives immediate feedback | Click or keypress → UI feedback ≤ 100 ms; switch/open historical task (within 1000 entries) ≤ 200 ms | Record interaction timeline |
| Event-stream latency | Agent step progress appears on screen in real time | Step event generation to UI display: P50 ≤ 200 ms, P95 ≤ 500 ms; after disconnect recovery, catch up missed events within 2 s | Instrumentation comparing event timestamp and render timestamp |
| Local directory access | Direct directory read, diff opens in seconds | After selecting directory ≤ 1 s to start reading; ≤ 500 files / 10k lines diff renders ≤ 300 ms | Sample repo with 500 files / 10k lines |

**Differences from the earlier draft of this document (corrected per experience.md, old values void)**:
- Cold start: old proposal 1.0 s / 2.0 s → current 1.5 s (cold) / 0.5 s (warm).
- Idle memory: old proposal 150 MB / 250 MB → current 300 MB; added single-task execution UI process ≤ 800 MB, no-task CPU idle < 1%.
- Event-stream latency: old proposal p95 ≤ 100 ms / 250 ms → current P50 ≤ 200 ms, P95 ≤ 500 ms; added 2 s catch-up after disconnect recovery.
- Added: operation response (≤ 100 ms / switch ≤ 200 ms), local directory access (≤ 1 s to start reading / diff ≤ 300 ms).
- Retained measurement items (not listed in experience.md, only for spike internal verification and measurement): event write overhead ≤ 5 ms/event, 1k event replay ≤ 1 s.

### D13–D14 Measurement Edition (≤ 1 day, boss addendum)

Tauri 2 empty shell wrapping the existing Web UI + Node sidecar, data only, no architecture commitment:
- Cold start: 20 runs, take median and P90;
- Idle RSS: process tree (shell + WebView + sidecar) aggregated;
- Installer package size;
- Event-stream latency: P50 / P95 under 1k events (same standard as experience.md).

## E. Pending One-Way Doors and Decision Record

### Decided (2026-12-29, boss)

- **Desktop shell: use Tauri 2 thin shell first** — Rust only for the thin shell, UI with Web frontend, kernel with Node sidecar first; **Electron kept as a written contingency**; **no pure Rust native UI**. D13–D14 Tauri 2 empty shell + Node sidecar measurement proceeds accordingly.
- **Core language: stay TS/Node** (after D14, decide whether to incrementally Rust-ify hot modules based on measurement trigger lines; do not switch to Rust before D4).
- **Launch platform: Windows first**, macOS later.

### Still Pending Decision

1. run/task/event core data model and external contract;
2. runtime selection: in-house vs SDK vs thin interface; ~~core language (TS vs Rust)~~ → decided: stay TS/Node, after D14 decide whether to incrementally Rust-ify hot modules based on measurement trigger lines;
3. multi-bot collaboration topology (centralized vs blackboard vs hierarchical) and whether to introduce cross-vendor protocols;
4. connector integration path: MCP vs in-house vs hosted platform;
5. ~~desktop shell selection~~ → decided: Tauri 2 thin shell (Electron written contingency; no pure Rust native UI); performance target standard according to `docs/experience.md` (recommended values, pending D13–D14 measurement calibration);
6. shell and backend process model → decided: Tauri 2 thin shell + Node sidecar; event transport details (HTTP+SSE vs stdio vs IPC) to be validated as D4–D6 land.

## F. Evidence Boundary

- Size/cold start/memory/latency are order-of-magnitude estimates, not measured; need same-machine benchmark calibration before selection.
- Does not constitute an architecture decision.
