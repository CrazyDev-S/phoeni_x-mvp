//! PhoeniX as a desktop app: the portal's pages (`apps/web`, exported as plain
//! files) in a window of their own. What a browser would have done for them is
//! here: opening links, saving downloads, showing other sites' pages, and
//! reaching the browser extension.

// No console window beside the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod downloads;
mod pages;
#[cfg(windows)]
mod winsock;

use tauri::{
    webview::{NewWindowResponse, PageLoadEvent},
    Manager, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

const WINDOW: &str = "main";

fn main() {
    tauri::Builder::default()
        // First, so a second launch ends here and brings the open window forward.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // Not get_webview_window, which finds none while the window also shows a page.
            if let Some(window) = app.get_window(WINDOW) {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::new().build())
        // Links are opened by `on_new_window` below, which also covers window.open.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(bridge::Extensions::default())
        .invoke_handler(tauri::generate_handler![
            bridge::extension_send,
            downloads::save_download,
            downloads::reveal_file,
            pages::page_open,
            pages::page_place,
            pages::page_back,
            pages::page_reload,
            pages::page_close,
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
                .on_page_load(|window, load| {
                    if matches!(load.event(), PageLoadEvent::Started) {
                        pages::close_all(window.app_handle());
                    }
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
