//! Moving the installed app to a newer version. Versions come from the PhoeniX
//! server the app is pointed at (`backend/app/api/v1/desktop.py`), and only one
//! signed with our key is ever kept (`plugins.updater` in tauri.conf.json).

use std::{sync::Mutex, time::Duration};

use tauri::{AppHandle, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Downloaded and checked, waiting for a good moment to restart.
#[derive(Default)]
pub struct Ready(Mutex<Option<(Update, Vec<u8>)>>);

/// Look for a newer version and download it. Returns the version that is now
/// ready to install, if there is one.
#[tauri::command]
pub async fn fetch_update(
    app: AppHandle,
    server: String,
    ready: State<'_, Ready>,
) -> Result<Option<String>, String> {
    fetch(&app, &server, &ready).await.map_err(|e| e.to_string())
}

async fn fetch(
    app: &AppHandle,
    server: &str,
    ready: &Ready,
) -> tauri_plugin_updater::Result<Option<String>> {
    // The updater fills in the {{names}}.
    let newest = Url::parse(&format!(
        "{server}/api/v1/desktop/updates/{{{{target}}}}-{{{{arch}}}}-{{{{bundle_type}}}}"
    ))?;
    let updater = app
        .updater_builder()
        .endpoints(vec![newest])?
        // However long the download takes, but never waiting on a dead line.
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(10))
                .read_timeout(Duration::from_secs(60))
        })
        .build()?;

    let Some(update) = updater.check().await? else {
        *ready.0.lock().unwrap() = None;
        return Ok(None);
    };
    let version = update.version.clone();
    let fetched = ready
        .0
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|(update, _)| update.version == version);
    if !fetched {
        let file = update.download(|_, _| {}, || {}).await?;
        *ready.0.lock().unwrap() = Some((update, file));
    }
    Ok(Some(version))
}

/// Install what was fetched, and open again as the new version. Returns only
/// when that failed.
#[tauri::command]
pub async fn install_update(app: AppHandle, ready: State<'_, Ready>) -> Result<(), String> {
    let Some((update, file)) = ready.0.lock().unwrap().take() else {
        return Err("There is no update to install.".into());
    };
    // On Windows the installer closes the app without the usual goodbye.
    let _ = app.save_window_state(StateFlags::all());
    if let Err(error) = update.install(&file) {
        *ready.0.lock().unwrap() = Some((update, file));
        return Err(error.to_string());
    }
    app.restart();
}
