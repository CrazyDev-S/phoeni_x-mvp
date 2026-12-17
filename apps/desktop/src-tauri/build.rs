fn main() {
    // Every command of the app's own is named here, so that a capability can
    // grant it: all but `page_report` to the portal (capabilities/default.json),
    // and `page_report` alone to Upwork's pages (capabilities/upwork.json). A
    // command missing here is refused to everyone.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "extension_send",
            "save_download",
            "reveal_file",
            "page_open",
            "page_place",
            "page_go",
            "page_back",
            "page_forward",
            "page_reload",
            "page_eval",
            "page_close",
            "page_report",
            "proxy_use",
            "proxy_test",
        ])),
    )
    .expect("failed to run tauri-build");
}
