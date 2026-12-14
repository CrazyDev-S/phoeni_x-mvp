//! Saving generated documents, which a browser's downloads would have done.

use std::{
    fs::OpenOptions,
    io::{ErrorKind, Write},
    path::Path,
};

use percent_encoding::percent_decode_str;
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager,
};
use tauri_plugin_opener::OpenerExt;

/// Write the request's bytes to Downloads, under the name in `x-file-name` or the
/// next free one after it. Returns where the file is.
#[tauri::command]
pub fn save_download(app: AppHandle, request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("There was no file to save.".into());
    };
    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|name| name.to_str().ok())
        .map(|name| safe_name(&percent_decode_str(name).decode_utf8_lossy()))
        .unwrap_or_else(|| "PhoeniX".into());
    let folder = app.path().download_dir().map_err(|e| e.to_string())?;

    for copy in 0.. {
        let path = folder.join(numbered(&name, copy));
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                file.write_all(bytes).map_err(|e| e.to_string())?;
                return Ok(path.to_string_lossy().into_owned());
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Couldn't save to {}: {e}", folder.display())),
        }
    }
    unreachable!()
}

/// Show a saved file in Explorer, Finder or the file manager.
#[tauri::command]
pub fn reveal_file(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|e| e.to_string())
}

/// A bare file name every system accepts, so it can only land in the folder.
fn safe_name(name: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c })
        .collect();
    let name = name.trim_matches(|c: char| c == '.' || c == ' ');
    if name.is_empty() { "PhoeniX".into() } else { name.into() }
}

/// "Resume.docx", then "Resume (1).docx", as browsers do.
fn numbered(name: &str, copy: u32) -> String {
    if copy == 0 {
        return name.into();
    }
    let path = Path::new(name);
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    match path.extension() {
        Some(ext) => format!("{stem} ({copy}).{}", ext.to_string_lossy()),
        None => format!("{stem} ({copy})"),
    }
}
