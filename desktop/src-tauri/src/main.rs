//! LOOM desktop shell — Tauri 2 thin shell + bundled Node sidecar.
//!
//! Responsibilities (thin shell only):
//!   1. locate bundled resources (`<resource_dir>/app`, `<resource_dir>/node/node.exe`)
//!   2. clean up a previous crashed instance's process tree from `%TEMP%\loom-desktop.pid`
//!   3. pick a free localhost port and spawn
//!        `<resources>/node/node.exe <resources>/app/bin/loom.js serve --port <p>
//!         --host 127.0.0.1 --data-dir <home>/.loom`
//!      with `<home>/.loom/.env` injected into the child environment (values never logged)
//!   4. poll `/api/health` (timeout + clear error window, never a blank page)
//!   5. open the system WebView2 on `http://127.0.0.1:<p>/`
//!   6. on window close / app exit kill the whole sidecar process tree
//!      (`taskkill /T /F /PID <child>`) so node + claude etc. do not linger
//!
//! Single instance is enforced by `tauri-plugin-single-instance`: a second
//! launch focuses the existing window and exits before spawning a sidecar.
//!
//! Measurement hooks (off by default):
//!   --ready-file <path>            write JSON markers on page-load finished / failure
//!   LOOM_DESKTOP_CDP_PORT=<port>   attach WebView2 remote debugging (CDP harness)
//!
//! Dev / test overrides (optional):
//!   LOOM_DESKTOP_RESOURCES_DIR     folder containing `app/` and `node/`
//!   LOOM_DESKTOP_APP_DIR           explicit app dir (contains bin/loom.js)
//!   LOOM_DESKTOP_NODE_EXE          explicit node.exe
//!   LOOM_DESKTOP_DATA_DIR          explicit data dir (default `<home>/.loom`)
//!   LOOM_DESKTOP_HEALTH_TIMEOUT_MS health wait timeout (default 20000)

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DEFAULT_HEALTH_TIMEOUT_MS: u64 = 20_000;

struct RuntimeState {
    child: Option<Child>,
    sidecar_pid: Option<u32>,
    pid_file: PathBuf,
    cleaned: bool,
}

struct AppState {
    rt: Mutex<RuntimeState>,
}

struct Logger {
    file: Option<File>,
}

impl Logger {
    fn new(path: &Path) -> Self {
        let file = OpenOptions::new().create(true).append(true).open(path).ok();
        Self { file }
    }
    fn log(&mut self, msg: &str) {
        let line = format!("[loom-desktop {}] {}\n", now_epoch_ms(), msg);
        if let Some(f) = self.file.as_mut() {
            let _ = f.write_all(line.as_bytes());
            let _ = f.flush();
        }
    }
}

fn now_epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn arg_value(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let prefix = format!("{name}=");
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
        if let Some(parent) = Path::new(p).parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(p, body);
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn js_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(windows)]
fn taskkill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &pid.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(windows))]
fn taskkill_tree(pid: u32) {
    let _ = Command::new("kill").args(["-9", &pid.to_string()]).status();
}

fn cleanup_state(state: &AppState) {
    let mut rt = match state.rt.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    if rt.cleaned {
        return;
    }
    rt.cleaned = true;
    // Kill the whole tree first (node + claude / any other descendants).
    if let Some(pid) = rt.sidecar_pid.take() {
        taskkill_tree(pid);
    }
    if let Some(mut child) = rt.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let _ = fs::remove_file(&rt.pid_file);
}

fn cleanup_sidecar(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        cleanup_state(&state);
    }
}

fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|e| format!("Failed to allocate a local port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read the local port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn http_health_ok(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    if stream
        .write_all(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .is_err()
    {
        return false;
    }
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if buf.len() > 16 * 1024 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buf);
    let status_ok = text.starts_with("HTTP/1.1 200") || text.starts_with("HTTP/1.0 200");
    status_ok && text.contains("\"ok\"") && text.contains("true")
}

fn wait_for_health(port: u16, child: &mut Child, timeout: Duration, log_path: &Path) -> Result<(), String> {
    let start = Instant::now();
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!(
                "Node sidecar exited early ({status}), port {port}. Check the log: {}",
                log_path.display()
            ));
        }
        if http_health_ok(port) {
            return Ok(());
        }
        if start.elapsed() >= timeout {
            return Err(format!(
                "Timed out waiting for the Node sidecar to become ready ({}s, port {port}). Check the log: {}",
                timeout.as_secs(),
                log_path.display()
            ));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
}

fn home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

fn resolve_data_dir() -> PathBuf {
    if let Ok(v) = std::env::var("LOOM_DESKTOP_DATA_DIR") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    home_dir().join(".loom")
}

fn pid_file_path() -> PathBuf {
    if let Ok(v) = std::env::var("LOOM_DESKTOP_PID_FILE") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    std::env::temp_dir().join("loom-desktop.pid")
}

fn health_timeout() -> Duration {
    let ms = std::env::var("LOOM_DESKTOP_HEALTH_TIMEOUT_MS")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|ms| *ms >= 500)
        .unwrap_or(DEFAULT_HEALTH_TIMEOUT_MS);
    Duration::from_millis(ms)
}

fn looks_like_app_dir(dir: &Path) -> bool {
    dir.join("bin").join("loom.js").is_file()
}

fn resolve_resources(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    // Explicit overrides first.
    if let (Ok(app_dir), Ok(node_exe)) = (
        std::env::var("LOOM_DESKTOP_APP_DIR"),
        std::env::var("LOOM_DESKTOP_NODE_EXE"),
    ) {
        if !app_dir.trim().is_empty() && !node_exe.trim().is_empty() {
            let a = PathBuf::from(app_dir);
            let n = PathBuf::from(node_exe);
            if looks_like_app_dir(&a) && n.is_file() {
                return Ok((a, n));
            }
        }
    }

    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = std::env::var("LOOM_DESKTOP_RESOURCES_DIR") {
        if !dir.trim().is_empty() {
            roots.push(PathBuf::from(dir));
        }
    }
    if let Ok(rd) = app.path().resource_dir() {
        roots.push(rd.clone());
        roots.push(rd.join("resources"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            roots.push(dir.to_path_buf());
            roots.push(dir.join("resources"));
        }
    }
    // Dev fallback: when running from `desktop/src-tauri` via cargo, staged assets live in `desktop/dist`.
    roots.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("dist"));

    let mut tried: Vec<String> = Vec::new();
    for root in roots {
        if tried.iter().any(|t| t == &root.display().to_string()) {
            continue;
        }
        tried.push(root.display().to_string());
        let app_candidates = [root.join("app"), root.clone()];
        let mut app_dir: Option<PathBuf> = None;
        for c in app_candidates {
            if looks_like_app_dir(&c) {
                app_dir = Some(c);
                break;
            }
        }
        let Some(app_dir) = app_dir else { continue };
        let node_candidates = [
            root.join("node").join("node.exe"),
            root.join("node.exe"),
            app_dir.join("node").join("node.exe"),
            app_dir.parent().map(|p| p.join("node").join("node.exe")).unwrap_or_default(),
        ];
        for n in node_candidates {
            if !n.as_os_str().is_empty() && n.is_file() {
                return Ok((app_dir, n));
            }
        }
    }

    Err(format!(
        "Bundled resources not found (app/bin/loom.js and node/node.exe).\nChecked locations:\n  - {}",
        tried.join("\n  - ")
    ))
}

fn load_dotenv(path: &Path) -> Vec<(String, String)> {
    let Ok(text) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut out: Vec<(String, String)> = Vec::new();
    for raw in text.lines() {
        let mut line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("export ") {
            line = rest.trim();
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let key = k.trim();
        let valid = !key.is_empty()
            && key.chars().enumerate().all(|(i, c)| {
                if i == 0 {
                    c.is_ascii_alphabetic() || c == '_'
                } else {
                    c.is_ascii_alphanumeric() || c == '_'
                }
            });
        if !valid {
            continue;
        }
        let mut value = v.trim().to_string();
        if value.len() >= 2
            && ((value.starts_with('"') && value.ends_with('"'))
                || (value.starts_with('\'') && value.ends_with('\'')))
        {
            value = value[1..value.len() - 1].to_string();
        }
        if value.is_empty() {
            continue;
        }
        out.push((key.to_string(), value));
    }
    out
}

fn process_image_name(pid: u32) -> Option<String> {
    let output = Command::new("tasklist")
        .args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let first = text.lines().next()?.trim();
    if !first.starts_with('"') {
        return None;
    }
    let end = first[1..].find('"')?;
    Some(first[1..1 + end].to_string())
}

fn process_cmdline(pid: u32) -> Option<String> {
    let script = format!(
        "(Get-CimInstance Win32_Process -Filter \"ProcessId={pid}\" | Select-Object -ExpandProperty CommandLine)"
    );
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
        .stdin(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).to_string())
}

fn process_cmdline_is_loom_sidecar(pid: u32) -> bool {
    let Some(cmd) = process_cmdline(pid) else {
        return false;
    };
    let lower = cmd.to_ascii_lowercase();
    lower.contains("loom.js") && lower.contains("serve")
}

fn cleanup_stale_pid_file(pid_file: &Path, my_pid: u32, logger: &mut Logger) {
    let Ok(text) = fs::read_to_string(pid_file) else {
        return;
    };
    let parsed: Option<serde_json::Value> = serde_json::from_str(&text).ok();
    let Some(v) = parsed else {
        let _ = fs::remove_file(pid_file);
        return;
    };
    let prev_pid = v.get("pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let prev_sidecar = v.get("sidecar_pid").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
    let mut cleaned = false;
    if prev_pid != 0 && prev_pid != my_pid {
        if let Some(img) = process_image_name(prev_pid) {
            let is_shell = img.eq_ignore_ascii_case("LOOM.exe")
                || img.eq_ignore_ascii_case("loom-desktop.exe");
            if is_shell {
                logger.log(&format!("Found a leftover LOOM process tree from the last run (pid={prev_pid}); cleaning it up"));
                taskkill_tree(prev_pid);
                cleaned = true;
            }
        }
    }
    if !cleaned && prev_sidecar != 0 && prev_sidecar != my_pid {
        let img = process_image_name(prev_sidecar);
        let is_node = img
            .as_deref()
            .map(|s| s.eq_ignore_ascii_case("node.exe"))
            .unwrap_or(false);
        let is_loom_sidecar = is_node && process_cmdline_is_loom_sidecar(prev_sidecar);
        logger.log(&format!(
            "stale sidecar check pid={prev_sidecar} image={:?} is_loom_sidecar={is_loom_sidecar}",
            img
        ));
        if is_loom_sidecar {
            logger.log(&format!("Found a leftover node sidecar from the last run (pid={prev_sidecar}); cleaning it up"));
            taskkill_tree(prev_sidecar);
        }
    } else if !cleaned {
        logger.log(&format!(
            "stale check: pid_file={} prev_pid={prev_pid} prev_sidecar={prev_sidecar} (nothing to clean)",
            pid_file.display()
        ));
    }
    let _ = fs::remove_file(pid_file);
}

struct Prepared {
    child: Child,
    sidecar_pid: u32,
    port: u16,
    sidecar_ready_ms: u128,
}

fn prepare_sidecar(
    app: &AppHandle,
    started: Instant,
    data_dir: &Path,
    pid_file: &Path,
    logger: &mut Logger,
) -> Result<Prepared, String> {
    let (app_dir, node_exe) = resolve_resources(app)?;
    logger.log(&format!("resources: app={} node={}", app_dir.display(), node_exe.display()));

    fs::create_dir_all(data_dir)
        .map_err(|e| format!("Failed to create data directory {}: {e}", data_dir.display()))?;
    let env_file = data_dir.join(".env");
    let env_pairs = load_dotenv(&env_file);
    if env_file.is_file() {
        // Only report the key count, never values.
        logger.log(&format!(
            "loaded {} key(s) from {} (values hidden)",
            env_pairs.len(),
            env_file.display()
        ));
    }

    let log_path = data_dir.join("desktop.log");
    let log_file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .map_err(|e| format!("Failed to open log file {}: {e}", log_path.display()))?;
    let log_err = log_file
        .try_clone()
        .map_err(|e| format!("Failed to duplicate the log handle: {e}"))?;

    let port = pick_free_port()?;
    let mut cmd = Command::new(&node_exe);
    cmd.arg(app_dir.join("bin").join("loom.js"))
        .arg("serve")
        .arg("--port")
        .arg(port.to_string())
        .arg("--host")
        .arg("127.0.0.1")
        .arg("--data-dir")
        .arg(data_dir)
        .current_dir(&app_dir)
        .envs(env_pairs.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(log_err));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start the Node sidecar ({}): {e}", node_exe.display()))?;
    let sidecar_pid = child.id();
    logger.log(&format!("sidecar spawned pid={sidecar_pid} port={port}"));

    if let Err(err) = wait_for_health(port, &mut child, health_timeout(), &log_path) {
        taskkill_tree(sidecar_pid);
        let _ = child.kill();
        let _ = child.wait();
        return Err(err);
    }
    let sidecar_ready_ms = started.elapsed().as_millis();

    let pid_info = serde_json::json!({
        "pid": std::process::id(),
        "sidecar_pid": sidecar_pid,
        "port": port,
        "started_at": now_epoch_ms(),
        "data_dir": data_dir.display().to_string(),
    });
    if let Some(parent) = pid_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(pid_file, pid_info.to_string());
    logger.log(&format!("sidecar healthy in {sidecar_ready_ms} ms"));
    Ok(Prepared {
        child,
        sidecar_pid,
        port,
        sidecar_ready_ms,
    })
}

fn append_log_line(line: &str) {
    let path = resolve_data_dir().join("desktop.log");
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "[loom-desktop {}] {}", now_epoch_ms(), line);
    }
}

/// Native folder picker for the "Add project" flow.
///
/// Frontend contract (fixed name + camelCase arg):
///   `window.__TAURI_INTERNALS__.invoke("pick_directory", { initialDir })`
/// Returns the selected absolute path, or `null` when the user cancels.
#[tauri::command]
async fn pick_directory(app: AppHandle, initial_dir: Option<String>) -> Option<String> {
    let initial = initial_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    append_log_line(&format!(
        "pick_directory invoked initial_dir={}",
        initial.as_deref().unwrap_or("(none)")
    ));
    let result = tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let mut builder = app.dialog().file();
        if let Some(dir) = initial.as_deref() {
            let mut normalized = if cfg!(windows) {
                dir.replace('/', "\\")
            } else {
                dir.to_string()
            };
            if let Some(rest) = normalized.strip_prefix("\\\\?\\") {
                normalized = rest.to_string();
            }
            let p = PathBuf::from(&normalized);
            if p.is_dir() {
                builder = builder.set_directory(&p);
            }
        }
        builder
            .blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten();
    append_log_line(&format!(
        "pick_directory result={}",
        result.as_deref().unwrap_or("(cancelled)")
    ));
    result
}

fn show_error_window(app: &AppHandle, message: &str, ready_file: &Option<String>, cdp_port: &Option<String>) -> tauri::Result<()> {
    write_marker(
        ready_file,
        &format!("{{\"ready\":false,\"error\":\"{}\"}}", json_escape(message)),
    );
    let init_script = format!("window.__LOOM_STARTUP_ERROR__ = {};", js_string(message));
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("LOOM")
        .inner_size(960.0, 640.0)
        .min_inner_size(640.0, 420.0)
        .initialization_script(&init_script);
    if let Some(cdp) = cdp_port {
        let args = format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={cdp} --remote-allow-origins=*"
        );
        builder = builder.additional_browser_args(&args);
    }
    builder.build()?;
    Ok(())
}

fn main() {
    let started = Instant::now();
    let ready_file = arg_value("--ready-file");
    let cdp_port = std::env::var("LOOM_DESKTOP_CDP_PORT")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| arg_value("--cdp-port"));
    let data_dir = resolve_data_dir();
    let data_dir_fallback = data_dir.clone();
    let ready_file_fallback = ready_file.clone();
    let pid_file = pid_file_path();
    let exe_pid = std::process::id();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![pick_directory])
        .setup(move |app| {
            let handle = app.handle().clone();
            // Create the data dir before opening the logger so the very first run
            // also records startup/cleanup lines in <dataDir>/desktop.log.
            let _ = fs::create_dir_all(&data_dir);
            let mut logger = Logger::new(&data_dir.join("desktop.log"));
            logger.log(&format!(
                "startup exe_pid={exe_pid} version={} data_dir={}",
                env!("CARGO_PKG_VERSION"),
                data_dir.display()
            ));
            cleanup_stale_pid_file(&pid_file, exe_pid, &mut logger);

            match prepare_sidecar(&handle, started, &data_dir, &pid_file, &mut logger) {
                Ok(prepared) => {
                    let sidecar_pid = prepared.sidecar_pid;
                    let port = prepared.port;
                    let sidecar_ready_ms = prepared.sidecar_ready_ms;
                    app.manage(AppState {
                        rt: Mutex::new(RuntimeState {
                            child: Some(prepared.child),
                            sidecar_pid: Some(sidecar_pid),
                            pid_file: pid_file.clone(),
                            cleaned: false,
                        }),
                    });
                    let url: url::Url = format!("http://127.0.0.1:{port}/")
                        .parse()
                        .map_err(|e| format!("invalid sidecar url: {e}"))?;
                    let marker = ready_file.clone();
                    let mut builder = WebviewWindowBuilder::new(&handle, "main", WebviewUrl::External(url))
                        .title("LOOM")
                        .inner_size(1280.0, 800.0)
                        .min_inner_size(960.0, 640.0)
                        .center();
                    if let Some(cdp) = cdp_port.clone() {
                        let args = format!(
                            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={cdp} --remote-allow-origins=*"
                        );
                        builder = builder.additional_browser_args(&args);
                    }
                    let built = builder
                        .on_page_load(move |_window, payload| {
                            if let PageLoadEvent::Finished = payload.event() {
                                let body = format!(
                                    "{{\"ready\":true,\"readyEpochMs\":{},\"sinceMainStartMs\":{},\"sidecarReadyMs\":{},\"exePid\":{},\"sidecarPid\":{},\"port\":{},\"dataDir\":\"{}\"}}",
                                    now_epoch_ms(),
                                    started.elapsed().as_millis(),
                                    sidecar_ready_ms,
                                    exe_pid,
                                    sidecar_pid,
                                    port,
                                    json_escape(&data_dir.display().to_string())
                                );
                                write_marker(&marker, &body);
                            }
                        })
                        .build();
                    if let Err(err) = built {
                        let msg = format!("Failed to create the LOOM window: {err}");
                        logger.log(&format!("startup failed: {msg}"));
                        if let Some(state) = app.try_state::<AppState>() {
                            cleanup_state(&state);
                        }
                        show_error_window(&handle, &msg, &ready_file, &cdp_port)?;
                    }
                }
                Err(err) => {
                    logger.log(&format!("startup failed: {err}"));
                    app.manage(AppState {
                        rt: Mutex::new(RuntimeState {
                            child: None,
                            sidecar_pid: None,
                            pid_file: pid_file.clone(),
                            cleaned: true,
                        }),
                    });
                    show_error_window(&handle, &err, &ready_file, &cdp_port)?;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!());

    match app {
        Ok(app) => {
            app.run(|app_handle, event| match event {
                RunEvent::WindowEvent {
                    event: WindowEvent::CloseRequested { .. },
                    ..
                } => {
                    cleanup_sidecar(app_handle);
                }
                RunEvent::ExitRequested { .. } => {
                    cleanup_sidecar(app_handle);
                }
                RunEvent::Exit => {
                    cleanup_sidecar(app_handle);
                }
                _ => {}
            });
        }
        Err(err) => {
            let msg = format!("Failed to create the LOOM window: {err}");
            write_marker(
                &ready_file_fallback,
                &format!("{{\"ready\":false,\"error\":\"{}\"}}", json_escape(&msg)),
            );
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(data_dir_fallback.join("desktop.log")) {
                let _ = writeln!(f, "[loom-desktop {}] {msg}", now_epoch_ms());
            }
            std::process::exit(1);
        }
    }
}
