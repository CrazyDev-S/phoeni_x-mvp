//! Other sites' pages inside the app's window, such as a job posting in Auto
//! apply or a tab of the Upwork browser. Each is a browser of its own, laid over
//! the room the portal leaves for it (`apps/web/src/lib/web-page.ts`). It is not
//! a frame in the portal's page, so no site can refuse to be shown.
//!
//! A page may go through the user's proxy (`proxy.rs`).
//!
//! These pages are strangers. Tauri refuses them every command, the app's own
//! included, with one exception: Upwork's pages, in the Upwork browser, may call
//! `page_report` to tell the portal what they show (`capabilities/upwork.json`).

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Rect, State, Url, Webview,
    WebviewUrl, Window,
};
use tauri_plugin_opener::OpenerExt;

use crate::proxy::{Relay, Upstream};

/// Left, top, width and height, as the portal's page measures them.
type Place = (f64, f64, f64, f64);

const PREFIX: &str = "page-";
static OPENED: AtomicU64 = AtomicU64::new(0);

/// Open an address at a place in the window. Returns the name the other
/// commands know the page by.
///
/// `profile` gives the page a browser of its own by that name: its sign-ins
/// apart from every other page's, and kept between runs, so the Upwork browser
/// stays signed in to one account. `script` runs in each page it loads, before
/// the page's own. With `tabs`, a link that asks for a new tab is the portal's
/// to open (`page-new-tab`), rather than this page's. With `proxy`, the page
/// reaches the web through that proxy (`proxy.rs`), in a browser of its own, as
/// a webview's proxy is fixed when its browser starts.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn page_open(
    window: Window,
    relay: State<'_, Relay>,
    url: String,
    place: Place,
    profile: Option<String>,
    script: Option<String>,
    tabs: Option<bool>,
    proxy: Option<Upstream>,
) -> Result<String, String> {
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    if let Some(name) = &profile {
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_lowercase()) {
            return Err(format!("not a browser's name: {name}"));
        }
    }
    let through = match proxy {
        Some(server) => {
            crate::proxy::supported()?;
            relay.set(Some(server));
            Some(relay.address().await?)
        }
        None => None,
    };
    let folder = match (&profile, &through) {
        (Some(name), Some(_)) => Some(format!("{name}-proxied")),
        (Some(name), None) => Some(name.clone()),
        (None, Some(_)) => Some("proxied".to_string()),
        (None, None) => None,
    };
    let kind = profile.as_deref().map(|name| format!("{name}-")).unwrap_or_default();
    let label = format!("{PREFIX}{kind}{}", OPENED.fetch_add(1, Ordering::Relaxed));
    let app = window.app_handle();
    let new_tabs = tabs.unwrap_or(false);

    let mail = app.clone();
    let (others, tab) = (app.clone(), label.clone());
    let mut page = WebviewBuilder::new(&label, WebviewUrl::External(url))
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
        // A new tab: the portal's, in a browser with tabs. Otherwise there is one
        // page here ("Apply" often asks for a new tab), so it goes there.
        .on_new_window(move |url, _features| {
            let (others, tab) = (others.clone(), tab.clone());
            tauri::async_runtime::spawn(async move {
                if let Some(page) = others.get_webview(&tab) {
                    if new_tabs {
                        let _ = page.emit("page-new-tab", json!({ "page": tab, "url": url.as_str() }));
                    } else {
                        let _ = page.navigate(url);
                    }
                }
            });
            NewWindowResponse::Deny
        })
        .on_page_load(|page: Webview, load| {
            let loading = matches!(load.event(), PageLoadEvent::Started);
            let news = json!({ "page": page.label(), "url": load.url().as_str(), "loading": loading });
            let _ = page.emit("page-load", news);
        });
    if let Some(folder) = folder {
        let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
        page = page.data_directory(data.join("browsers").join(folder));
    }
    // Never on macOS, where `supported` has refused already.
    #[cfg(not(target_os = "macos"))]
    if let Some(relay) = &through {
        page = page.proxy_url(Url::parse(relay).map_err(|e| e.to_string())?);
    }
    if let Some(script) = &script {
        page = page.initialization_script(script.as_str());
    }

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

/// Take a page to another address, as its address bar would.
#[tauri::command]
pub async fn page_go(app: AppHandle, page: String, url: String) -> Result<(), String> {
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    if let Some(page) = find(&app, &page) {
        page.navigate(url).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn page_back(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.eval("history.back()");
    }
}

#[tauri::command]
pub async fn page_forward(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.eval("history.forward()");
    }
}

#[tauri::command]
pub async fn page_reload(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.reload();
    }
}

/// Run the portal's script in a page, such as asking an Upwork page to read
/// Upwork's store. A page answers through `page_report`, if it may.
#[tauri::command]
pub async fn page_eval(app: AppHandle, page: String, script: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.eval(script.as_str());
    }
}

#[tauri::command]
pub async fn page_close(app: AppHandle, page: String) {
    if let Some(page) = find(&app, &page) {
        let _ = page.close();
    }
}

/// What a page's script says it shows, passed to the portal as it is. The one
/// command a page may call, and only Upwork's pages (`capabilities/upwork.json`).
/// It is the page's word, as a browser extension reading the page would have it.
#[tauri::command]
pub async fn page_report(webview: Webview, report: Value) {
    if webview.label().starts_with(PREFIX) {
        let news = json!({ "page": webview.label(), "report": report });
        let _ = webview.emit("page-report", news);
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
