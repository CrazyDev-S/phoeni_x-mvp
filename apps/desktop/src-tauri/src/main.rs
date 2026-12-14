//! PhoeniX as a desktop app: the portal's pages (`apps/web`, exported as plain
//! files) in a window of their own. What a browser would have done for them is
//! here: opening links, saving downloads, reaching the browser extension, and
//! moving to a newer version.

// No console window beside the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod downloads;
mod updates;

use tauri::{webview::NewWindowResponse, Manager, Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

const WINDOW: &str = "main";

fn main() {
    tauri::Builder::default()
        // First, so a second launch ends here and brings the open window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window(WINDOW) {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Links are opened by `on_new_window` below, which also covers window.open.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(bridge::Extensions::default())
        .manage(updates::Ready::default())
        .invoke_handler(tauri::generate_handler![
            bridge::extension_send,
            downloads::save_download,
            downloads::reveal_file,
            updates::fetch_update,
            updates::install_update,
        ])
        .setup(|app| {
            let links = app.handle().clone();
            WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::default())
                .title("PhoeniX")
                .inner_size(1360.0, 860.0)
                .min_inner_size(720.0, 560.0)
                // The pages handle drops themselves: uploads, and the board's cards.
                .disable_drag_drop_handler()
                .on_new_window(move |url, _features| {
                    if for_browser(&url) {
                        let _ = links.opener().open_url(url, None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            tauri::async_runtime::spawn(bridge::listen(app.handle().clone()));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("PhoeniX could not start");
}

/// The app's own pages (tauri://localhost, or http://tauri.localhost on
/// Windows) exist only in this window.
fn for_browser(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto") && url.host_str() != Some("tauri.localhost")
}
