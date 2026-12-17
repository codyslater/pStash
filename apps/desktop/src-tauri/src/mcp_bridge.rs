use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

pub const DEFAULT_WS_BRIDGE_PORT: u16 = 47821;
const MAX_WS_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_WS_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Returns `true` only for loopback browser origins (`localhost`, `127.0.0.1`, `[::1]`)
/// and Tauri WebView origins (`tauri://localhost`, `https://tauri.localhost`).
pub fn is_allowed_ws_origin(origin: &str) -> bool {
    let lower = origin.trim().to_ascii_lowercase();
    if lower == "tauri://localhost"
        || lower == "https://tauri.localhost"
        || lower == "http://tauri.localhost"
    {
        return true;
    }

    let rest = if let Some(r) = lower.strip_prefix("http://") {
        r
    } else if let Some(r) = lower.strip_prefix("https://") {
        r
    } else {
        return false;
    };

    // Origin must not contain path/query/userinfo
    if rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return false;
    }

    let host = if rest.starts_with('[') {
        match rest.find(']') {
            Some(end) => {
                let tail = &rest[end + 1..];
                if !tail.is_empty() && !tail.starts_with(':') {
                    return false;
                }
                if let Some(port_str) = tail.strip_prefix(':') {
                    if port_str.is_empty() || !port_str.chars().all(|c| c.is_ascii_digit()) {
                        return false;
                    }
                }
                &rest[..=end]
            }
            None => return false,
        }
    } else if let Some((h, port_str)) = rest.split_once(':') {
        if port_str.is_empty() || !port_str.chars().all(|c| c.is_ascii_digit()) {
            return false;
        }
        h
    } else {
        rest
    };

    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

#[derive(Debug, Clone)]
struct BroadcastEnvelope {
    sender_id: u64,
    target_client_id: Option<u64>,
    payload: String,
}

struct ConnectedClientGuard {
    counter: Arc<AtomicUsize>,
}

impl Drop for ConnectedClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub port: u16,
    pub url: String,
    pub listening: bool,
    pub connected_clients: usize,
    pub events_relayed: u64,
}

pub struct BridgeState {
    pub port: u16,
    bound_port: Arc<AtomicU16>,
    listening: Arc<AtomicBool>,
    connected_clients: Arc<AtomicUsize>,
    events_relayed: Arc<AtomicU64>,
    latest_ui_snapshot: Arc<RwLock<Option<String>>>,
    tx: broadcast::Sender<BroadcastEnvelope>,
}

impl BridgeState {
    pub fn new(port: u16) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            port,
            bound_port: Arc::new(AtomicU16::new(port)),
            listening: Arc::new(AtomicBool::new(false)),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            events_relayed: Arc::new(AtomicU64::new(0)),
            latest_ui_snapshot: Arc::new(RwLock::new(None)),
            tx,
        }
    }

    pub fn cache_ui_snapshot(&self, payload: String) {
        if let Ok(mut guard) = self.latest_ui_snapshot.write() {
            *guard = Some(payload);
        }
    }

    pub fn get_cached_ui_snapshot(&self) -> Option<String> {
        self.latest_ui_snapshot
            .read()
            .ok()
            .and_then(|g| g.clone())
    }

    pub fn set_bound_port(&self, port: u16) {
        self.bound_port.store(port, Ordering::Relaxed);
    }

    pub fn status(&self) -> BridgeStatus {
        let actual_port = self.bound_port.load(Ordering::Relaxed);
        BridgeStatus {
            port: actual_port,
            url: format!("ws://127.0.0.1:{}", actual_port),
            listening: self.listening.load(Ordering::Relaxed),
            connected_clients: self.connected_clients.load(Ordering::Relaxed),
            events_relayed: self.events_relayed.load(Ordering::Relaxed),
        }
    }

    pub fn broadcast_internal(&self, payload: String) -> usize {
        self.events_relayed.fetch_add(1, Ordering::Relaxed);
        self.tx
            .send(BroadcastEnvelope {
                sender_id: 0,
                target_client_id: None,
                payload,
            })
            .unwrap_or(0)
    }
}

async fn bind_ws_listener_with_fallback(requested_port: u16) -> Result<TcpListener, std::io::Error> {
    if requested_port == 0 {
        return TcpListener::bind("127.0.0.1:0").await;
    }
    let mut last_err = None;
    for offset in 0..=10u16 {
        if let Some(p) = requested_port.checked_add(offset) {
            let addr = format!("127.0.0.1:{}", p);
            match TcpListener::bind(&addr).await {
                Ok(l) => return Ok(l),
                Err(e) => last_err = Some(e),
            }
        }
    }
    match TcpListener::bind("127.0.0.1:0").await {
        Ok(l) => Ok(l),
        Err(e) => Err(last_err.unwrap_or(e)),
    }
}

/// Starts the local loopback WebSocket hub (`ws://127.0.0.1:47821` with fallback on collision)
/// that relays `SyncEvent` payloads between `pstash` CLI, MCP servers, and the Desktop WebView,
/// while also emitting Tauri `"pstash://sync"` events.
pub fn start_ws_bridge(app: AppHandle, state: Arc<BridgeState>) {
    let port = state.port;
    tauri::async_runtime::spawn(async move {
        let listener = match bind_ws_listener_with_fallback(port).await {
            Ok(l) => {
                if let Ok(local_addr) = l.local_addr() {
                    state.set_bound_port(local_addr.port());
                }
                state.listening.store(true, Ordering::Relaxed);
                l
            }
            Err(err) => {
                eprintln!(
                    "[pstash-ws-bridge] Could not bind loopback WS listener starting at port {}: {}",
                    port, err
                );
                return;
            }
        };

        let next_client_id = Arc::new(AtomicU64::new(1));

        loop {
            let (stream, _peer) = match listener.accept().await {
                Ok(pair) => pair,
                Err(_) => continue,
            };

            let client_id = next_client_id.fetch_add(1, Ordering::Relaxed);
            let app_clone = app.clone();
            let state_clone = Arc::clone(&state);

            tauri::async_runtime::spawn(async move {
                handle_client_connection(stream, client_id, app_clone, state_clone).await;
            });
        }
    });
}

async fn accept_checked_ws(
    stream: TcpStream,
) -> Result<tokio_tungstenite::WebSocketStream<TcpStream>, tokio_tungstenite::tungstenite::Error> {
    let mut cfg = WebSocketConfig::default();
    cfg.max_message_size = Some(MAX_WS_MESSAGE_BYTES);
    cfg.max_frame_size = Some(MAX_WS_FRAME_BYTES);

    tokio_tungstenite::accept_hdr_async_with_config(
        stream,
        |req: &Request, resp: Response| {
            if let Some(origin_val) = req.headers().get("origin") {
                let allowed = origin_val
                    .to_str()
                    .map(is_allowed_ws_origin)
                    .unwrap_or(false);
                if !allowed {
                    let mut err_resp = ErrorResponse::new(Some(
                        "Forbidden: non-localhost WebSocket Origin rejected".to_string(),
                    ));
                    *err_resp.status_mut() = StatusCode::FORBIDDEN;
                    return Err(err_resp);
                }
            }
            Ok(resp)
        },
        Some(cfg),
    )
    .await
}

async fn handle_client_connection(
    stream: TcpStream,
    client_id: u64,
    app: AppHandle,
    state: Arc<BridgeState>,
) {
    let ws_stream = match accept_checked_ws(stream).await {
        Ok(ws) => ws,
        Err(_) => return,
    };

    state.connected_clients.fetch_add(1, Ordering::Relaxed);
    let _client_guard = ConnectedClientGuard {
        counter: Arc::clone(&state.connected_clients),
    };
    let (mut ws_sender, mut ws_receiver) = ws_stream.split();
    let mut rx = state.tx.subscribe();

    // Forward broadcast messages from other clients (or targeted replies) to this WebSocket connection
    let send_task = tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(env) => {
                    if let Some(target_id) = env.target_client_id {
                        if target_id != client_id {
                            continue;
                        }
                    } else if env.sender_id == client_id {
                        continue;
                    }
                    if ws_sender.send(Message::Text(env.payload.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    });

    // Read incoming SyncEvent frames from this client, relay to all peers + emit Tauri event
    while let Some(frame) = ws_receiver.next().await {
        match frame {
            Ok(Message::Text(raw_text)) => {
                let text = raw_text.to_string();
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    continue;
                }

                // Validate JSON before broadcasting & emitting
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    state.events_relayed.fetch_add(1, Ordering::Relaxed);
                    let ev_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

                    // Cache latest live workbench UI snapshot so MCP clients get instant context
                    if ev_type == "ui.state.snapshot" {
                        state.cache_ui_snapshot(text.clone());
                    }

                    // If an MCP/CLI client requests live UI state, route cached snapshot ONLY to requesting client
                    if ev_type == "ui.state.request" {
                        if let Some(cached) = state.get_cached_ui_snapshot() {
                            let _ = state.tx.send(BroadcastEnvelope {
                                sender_id: 0,
                                target_client_id: Some(client_id),
                                payload: cached,
                            });
                        }
                    }

                    // Relay to all other connected WebSocket clients (including apps/web App.tsx)
                    let _ = state.tx.send(BroadcastEnvelope {
                        sender_id: client_id,
                        target_client_id: None,
                        payload: text.clone(),
                    });

                    // Also emit native Tauri event for listeners subscribing via @tauri-apps/api/event
                    let _ = app.emit("pstash://sync", &parsed);

                    // If CLI requested `pstash open` with focusWindow, bring main window forward
                    if ev_type == "construct.opened" {
                        let should_focus = parsed
                            .get("payload")
                            .and_then(|p| p.get("focusWindow"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(true);
                        if should_focus {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                    }
                }
            }
            Ok(Message::Close(_)) => break,
            Ok(Message::Ping(_)) | Ok(Message::Pong(_)) | Ok(Message::Binary(_)) => {}
            Ok(_) => {}
            Err(_) => break,
        }
    }

    send_task.abort();
}

/// Returns live status (actual bound port, URL, and counters) of the local WebSocket sync hub.
#[tauri::command]
pub fn get_bridge_status(state: State<'_, Arc<BridgeState>>) -> BridgeStatus {
    state.status()
}

/// Backward-compatible alias for `get_bridge_status`.
#[tauri::command]
pub fn ws_bridge_status(state: State<'_, Arc<BridgeState>>) -> BridgeStatus {
    state.status()
}

/// Broadcasts a `SyncEvent` JSON payload from the WebView to all connected WebSocket clients.
#[tauri::command]
pub fn ws_bridge_broadcast(
    app: AppHandle,
    state: State<'_, Arc<BridgeState>>,
    event: serde_json::Value,
) -> Result<usize, String> {
    let serialized =
        serde_json::to_string(&event).map_err(|e| format!("Invalid SyncEvent JSON: {}", e))?;
    if event.get("type").and_then(|v| v.as_str()) == Some("ui.state.snapshot") {
        state.cache_ui_snapshot(serialized.clone());
    }
    let delivered = state.broadcast_internal(serialized);
    let _ = app.emit("pstash://sync", &event);
    Ok(delivered)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn validates_localhost_and_tauri_origins_only() {
        assert!(is_allowed_ws_origin("http://localhost:5173"));
        assert!(is_allowed_ws_origin("http://127.0.0.1:47821"));
        assert!(is_allowed_ws_origin("http://[::1]:5173"));
        assert!(is_allowed_ws_origin("tauri://localhost"));
        assert!(is_allowed_ws_origin("https://tauri.localhost"));

        assert!(!is_allowed_ws_origin("https://evil.example"));
        assert!(!is_allowed_ws_origin("http://localhost.evil.example"));
        assert!(!is_allowed_ws_origin("http://127.0.0.1.evil.example:5173"));
        assert!(!is_allowed_ws_origin("http://localhost@evil.example"));
        assert!(!is_allowed_ws_origin("null"));
    }

    #[tokio::test]
    async fn rejects_non_localhost_origin_on_ws_upgrade() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("local_addr");

        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.expect("accept");
            accept_checked_ws(stream).await.is_ok()
        });

        let mut client = TcpStream::connect(addr).await.expect("connect");
        let req = format!(
            "GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: https://evil.attacker.example\r\n\r\n",
            addr.port()
        );
        client.write_all(req.as_bytes()).await.expect("write");

        let mut resp_buf = [0u8; 512];
        let n = client.read(&mut resp_buf).await.expect("read");
        let resp = String::from_utf8_lossy(&resp_buf[..n]);
        assert!(resp.contains("403"), "Expected 403 Forbidden, got: {}", resp);

        let accepted = server.await.expect("server join");
        assert!(!accepted, "Non-localhost WS upgrade must be rejected");
    }

    #[test]
    fn bridge_state_reports_actual_bound_port() {
        let state = BridgeState::new(0);
        state.set_bound_port(49123);
        let status = state.status();
        assert_eq!(status.port, 49123);
        assert_eq!(status.url, "ws://127.0.0.1:49123");
    }

    #[tokio::test]
    async fn ws_bridge_falls_back_when_port_is_occupied_and_raii_guard_decrements() {
        let occupied = TcpListener::bind("127.0.0.1:0").await.expect("bind occupied");
        let port = occupied.local_addr().unwrap().port();
        let fallback = bind_ws_listener_with_fallback(port)
            .await
            .expect("fallback bind should succeed");
        let fallback_port = fallback.local_addr().unwrap().port();
        assert_ne!(fallback_port, port);
        drop(fallback);
        drop(occupied);

        let counter = Arc::new(AtomicUsize::new(1));
        {
            let _g = ConnectedClientGuard {
                counter: Arc::clone(&counter),
            };
            assert_eq!(counter.load(Ordering::Relaxed), 1);
        }
        assert_eq!(counter.load(Ordering::Relaxed), 0);
    }
}
