//! Other sites' pages inside the app's window, such as a job posting in Auto
//! apply. Each is a browser of its own, laid over the room the portal leaves for
//! it (`apps/web/src/components/desktop/web-page.tsx`). It is not a frame in the
//! portal's page, so no site can refuse to be shown.
//!
//! These pages are strangers. Tauri refuses them every command, the app's own
//! included, unless a capability names their address; none does.

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::json;
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, Url, Webview, WebviewUrl,
    Window,
};
use tauri_plugin_opener::OpenerExt;

/// Left, top, width and height, as the portal's page measures them.
type Place = (f64, f64, f64, f64);

const PREFIX: &str = "page-";
static OPENED: AtomicU64 = AtomicU64::new(0);

/// Open an address at a place in the window. Returns the name the other
/// commands know the page by.
#[tauri::command]
pub async fn page_open(window: Window, url: String, place: Place) -> Result<String, String> {
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    let label = format!("{PREFIX}{}", OPENED.fetch_add(1, Ordering::Relaxed));
    let app = window.app_handle();

    let mail = app.clone();
    let (tabs, tab) = (app.clone(), label.clone());
    let page = WebviewBuilder::new(&label, WebviewUrl::External(url))
        .on_navigation(move |url| match url.scheme() {
            // The app's own pages belong to the portal's browser.
            "http" | "https" => url.host_str() != Some("tauri.localhost"),
            "about" | "blob" | "data" => true,
            "mailto" => {
                let _ = mail.opener().open_url(url.as_str(), None::<&str>);
                false
            }
            _ => false,
        })
        // "Apply" often asks for a new tab. There is one page here, so it goes there.
        .on_new_window(move |url, _features| {
            let (tabs, tab) = (tabs.clone(), tab.clone());
            tauri::async_runtime::spawn(async move {
                if let Some(page) = tabs.get_webview(&tab) {
                    let _ = page.navigate(url);
                }
            });
            NewWindowResponse::Deny
        })
        .on_page_load(|page: Webview, load| {
            let loading = matches!(load.event(), PageLoadEvent::Started);
            let news = json!({ "page": page.label(), "url": load.url().as_str(), "loading": loading });
            let _ = page.emit("page-load", news);
        });

    let (x, y, width, height) = place;
    window
        .add_child(page, LogicalPosition::new(x, y), LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    Ok(label)
}

/// Keep a page over its room. No place hides it: it would cover whatever the
/// portal has put in front.
#[tauri::command]
pub async fn page_place(app: AppHandle, page: String, place: Option<Place>) -> Result<(), String> {
    let Some(page) = find(&app, &page) else {
        return Ok(());
    };
    let done = match place {
        Some((x, y, width, height)) => page
            .set_bounds(Rect {
                position: LogicalPosition::new(x, y).into(),
                size: LogicalSize::new(width, height).into(),
            })
            .and_then(|()| page.show()),
        None => page.hide(),
    };
    done.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn page_back(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.eval("history.back()");
    }
}

#[tauri::command]
pub async fn page_reload(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.reload();
    }
}

#[tauri::command]
pub async fn page_close(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.close();
    }
}

/// The portal's page is loading afresh and has forgotten the pages it opened.
pub fn close_all(app: &AppHandle) {
    let open: Vec<Webview> = app
        .webviews()
        .into_values()
        .filter(|page| page.label().starts_with(PREFIX))
        .collect();
    // Not from inside the event this is called in: Windows can lock up there.
    tauri::async_runtime::spawn(async move {
        for page in open {
            let _ = page.close();
        }
    });
}

/// One of the pages opened here, never the portal's own.
fn find(app: &AppHandle, page: &str) -> Option<Webview> {
    app.get_webview(page).filter(|_| page.starts_with(PREFIX))
}
