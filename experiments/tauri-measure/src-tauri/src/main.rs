//! D13-D14 measurement-only Tauri 2 thin shell.
//!
//! Rust does only three things:
//!   1. start the existing Node sidecar (`node bin/baton.js serve --provider scripted --port <free> --data-dir <tmp>`)
//!   2. open a Tauri window (system WebView2) on `http://127.0.0.1:<port>/`
//!   3. kill the sidecar when the app / window exits
//!
//! It is NOT part of the product code and is not imported by the Node kernel.
//! A `--ready-file <path>` argument records timing markers (epoch ms) once the
//! page load finishes, so the measurement harness can compute cold-start time
//! without screen-scraping the window.
//!
//! Env overrides:
//!   BATON_REPO_DIR   repo root containing bin/baton.js (else: walk up from exe / compile-time path)
//!   BATON_TAURI_SCRIPT  optional scripted-provider script path forwarded to `serve --script`

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::net::TcpListener;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::webview::PageLoadEvent;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

struct Sidecar(Mutex<Option<Child>>);

fn now_epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn arg_value(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let prefix = format!("{}=", name);
    let mut i = 0;
    while i < args.len() {
        if args[i] == name && i + 1 < args.len() {
            return Some(args[i + 1].clone());
        }
        if let Some(rest) = args[i].strip_prefix(&prefix) {
            return Some(rest.to_string());
        }
        i += 1;
    }
    None
}

fn write_marker(path: &Option<String>, body: &str) {
    if let Some(p) = path {
        let _ = fs::write(p, body);
    }
}

fn looks_like_repo(dir: &Path) -> bool {
    dir.join("bin").join("baton.js").is_file()
}

fn resolve_repo() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("BATON_REPO_DIR") {
        let pb = PathBuf::from(p);
        if looks_like_repo(&pb) {
            return Some(pb);
        }
    }
    if let Some(p) = arg_value("--repo") {
        let pb = PathBuf::from(p);
        if looks_like_repo(&pb) {
            return Some(pb);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..10 {
            match cur {
                Some(dir) => {
                    if looks_like_repo(&dir) {
                        return Some(dir);
                    }
                    cur = dir.parent().map(|p| p.to_path_buf());
                }
                None => break,
            }
        }
    }
    if let Ok(manifest) = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..").canonicalize() {
        if looks_like_repo(&manifest) {
            return Some(manifest);
        }
    }
    None
}

fn spawn_sidecar(repo: &Path) -> Result<(Child, u16), String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("bind free port failed: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("local_addr failed: {}", e))?
        .port();
    drop(listener);

    let data_dir = std::env::temp_dir().join("baton-tauri-measure-data");
    let mut cmd = Command::new("node");
    cmd.arg(repo.join("bin").join("baton.js"))
        .arg("serve")
        .arg("--provider")
        .arg("scripted")
        .arg("--port")
        .arg(port.to_string())
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--data-dir")
        .arg(&data_dir);

    if let Ok(script) = std::env::var("BATON_TAURI_SCRIPT") {
        if !script.is_empty() {
            cmd.arg("--script").arg(script);
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("failed to spawn node sidecar: {}", e))?;
    Ok((child, port))
}

fn wait_for_port(port: u16, child: &mut Child) -> Result<(), String> {
    for _ in 0..1000 {
        if TcpStream::connect(("127.0.0.1", port)).is_ok() {
            return Ok(());
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("sidecar exited early with status {}", status));
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Err(format!("sidecar did not listen on port {} within 20s", port))
}

fn stop_sidecar(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Sidecar>() {
        if let Ok(mut guard) = state.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn main() {
    let started = Instant::now();
    let ready_file = arg_value("--ready-file");

    let repo = match resolve_repo() {
        Some(r) => r,
        None => {
            write_marker(&ready_file, "{\"ready\":false,\"error\":\"cannot locate repo with bin/baton.js\"}");
            std::process::exit(2);
        }
    };

    let (mut child, port) = match spawn_sidecar(&repo) {
        Ok(x) => x,
        Err(e) => {
            write_marker(&ready_file, &format!("{{\"ready\":false,\"error\":\"{}\"}}", e.replace('"', "'")));
            std::process::exit(1);
        }
    };
    let sidecar_pid = child.id();
    if let Err(e) = wait_for_port(port, &mut child) {
        let _ = child.kill();
        let _ = child.wait();
        write_marker(&ready_file, &format!("{{\"ready\":false,\"error\":\"{}\"}}", e.replace('"', "'")));
        std::process::exit(1);
    }
    let sidecar_ready_ms = started.elapsed().as_millis();
    let exe_pid = std::process::id();
    let cdp_port = std::env::var("BATON_TAURI_CDP_PORT")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| arg_value("--cdp-port"));

    let ready_file_for_window = ready_file.clone();
    let app = tauri::Builder::default()
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                stop_sidecar(window.app_handle());
            }
        })
        .setup(move |app| {
            app.manage(Sidecar(Mutex::new(Some(child))));
            let url: url::Url = format!("http://127.0.0.1:{}/", port)
                .parse()
                .map_err(|e| format!("invalid sidecar url: {}", e))?;
            let marker = ready_file_for_window.clone();
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("BATON Measure")
                .inner_size(1100.0, 760.0);
            if let Some(cdp) = cdp_port.clone() {
                // Measurement-only: allow the harness to attach via CDP (needed for the 1k-event UI latency probe).
                let args = format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={} --remote-allow-origins=*",
                    cdp
                );
                builder = builder.additional_browser_args(&args);
            }
            builder
                .on_page_load(move |_window, payload| {
                    if let PageLoadEvent::Finished = payload.event() {
                        let body = format!(
                            "{{\"ready\":true,\"readyEpochMs\":{},\"sinceMainStartMs\":{},\"sidecarReadyMs\":{},\"exePid\":{},\"sidecarPid\":{},\"port\":{}}}",
                            now_epoch_ms(),
                            started.elapsed().as_millis(),
                            sidecar_ready_ms,
                            exe_pid,
                            sidecar_pid,
                            port
                        );
                        write_marker(&marker, &body);
                    }
                })
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!());

    match app {
        Ok(app) => {
            app.run(move |app_handle, event| {
                if let RunEvent::Exit = event {
                    stop_sidecar(app_handle);
                }
            });
        }
        Err(e) => {
            write_marker(&ready_file, &format!("{{\"ready\":false,\"error\":\"tauri build failed: {}\"}}", e.to_string().replace('"', "'")));
            std::process::exit(1);
        }
    }
}
