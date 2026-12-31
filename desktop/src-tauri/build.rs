fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            // Generates the `allow-pick-directory` / `deny-pick-directory` permissions
            // for the app command (needed for the remote-origin capability that lets
            // the localhost web UI invoke it from the WebView).
            tauri_build::AppManifest::new().commands(&["pick_directory"]),
        ),
    )
    .expect("failed to run tauri-build");
}
