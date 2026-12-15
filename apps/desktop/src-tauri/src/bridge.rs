//! The line to the PhoeniX browser extension. The portal in a browser tab talks
//! to it in window messages; this window is not in that browser, so the
//! extension connects here instead (`apps/extension/src/lib/desktop-link.ts`).
//! The messages are the portal's own (`apps/web/src/lib/extension-bridge.ts`)
//! and only pass through.

use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::mpsc,
};
use tokio_tungstenite::{
    accept_hdr_async,
    tungstenite::{
        handshake::server::{ErrorResponse, Request, Response},
        http::StatusCode,
        Message,
    },
};

/// On 127.0.0.1, this computer only. The extension has the same port.
const PORT: u16 = 47615;

/// The browsers connected now, the latest last.
#[derive(Default)]
pub struct Extensions {
    next: AtomicU64,
    open: Mutex<Vec<(u64, mpsc::UnboundedSender<String>)>>,
}

/// Pass a request on. To one browser only: two would each do what it asks.
#[tauri::command]
pub fn extension_send(message: Value, extensions: State<'_, Extensions>) -> bool {
    let open = extensions.open.lock().unwrap();
    open.last()
        .is_some_and(|(_, line)| line.send(message.to_string()).is_ok())
}

pub async fn listen(app: AppHandle) {
    let listener = loop {
        match bind().await {
            Ok(listener) => break listener,
            // Started again at once, the window before this one may still be closing.
            Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
        }
    };
    loop {
        match listener.accept().await {
            Ok((stream, _)) => {
                tauri::async_runtime::spawn(serve(app.clone(), stream));
            }
            Err(_) => tokio::time::sleep(Duration::from_secs(1)).await,
        }
    }
}

#[cfg(windows)]
async fn bind() -> std::io::Result<TcpListener> {
    TcpListener::from_std(crate::winsock::listen_here(PORT)?)
}

#[cfg(not(windows))]
async fn bind() -> std::io::Result<TcpListener> {
    TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, PORT)).await
}

async fn serve(app: AppHandle, stream: TcpStream) {
    let Ok(socket) = accept_hdr_async(stream, only_extensions).await else {
        return;
    };
    let (mut outgoing, mut incoming) = socket.split();
    let (line, mut requests) = mpsc::unbounded_channel::<String>();
    let extensions = app.state::<Extensions>();
    let id = extensions.next.fetch_add(1, Ordering::Relaxed);
    extensions.open.lock().unwrap().push((id, line));

    loop {
        tokio::select! {
            Some(request) = requests.recv() => {
                if outgoing.send(Message::text(request)).await.is_err() {
                    break;
                }
            }
            heard = incoming.next() => match heard {
                Some(Ok(Message::Text(text))) => {
                    if let Ok(reply) = serde_json::from_str::<Value>(&text) {
                        let _ = app.emit("extension-reply", reply);
                    }
                }
                Some(Ok(_)) => {}
                _ => break,
            },
        }
    }

    extensions.open.lock().unwrap().retain(|(open, _)| *open != id);
}

/// Any web page can try a local port, but a browser always says who is asking,
/// and a page cannot say it is an extension.
#[allow(clippy::result_large_err)]
fn only_extensions(request: &Request, response: Response) -> Result<Response, ErrorResponse> {
    let from_extension = request
        .headers()
        .get("origin")
        .and_then(|origin| origin.to_str().ok())
        .is_some_and(|origin| origin.starts_with("chrome-extension://"));
    if from_extension {
        return Ok(response);
    }
    let mut refused = ErrorResponse::new(None);
    *refused.status_mut() = StatusCode::FORBIDDEN;
    Err(refused)
}
