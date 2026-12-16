use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;

pub const DEFAULT_WS_BRIDGE_PORT: u16 = 47821;

#[derive(Debug, Clone)]
struct BroadcastEnvelope {
    sender_id: u64,
    payload: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeStatus {
    pub url: String,
    pub listening: bool,
    pub connected_clients: usize,
    pub events_relayed: u64,
}

pub struct BridgeState {
    pub port: u16,
    listening: Arc<AtomicBool>,
    connected_clients: Arc<AtomicUsize>,
    events_relayed: Arc<AtomicU64>,
    tx: broadcast::Sender<BroadcastEnvelope>,
}

impl BridgeState {
    pub fn new(port: u16) -> Self {
        let (tx, _) = broadcast::channel(256);
        Self {
            port,
            listening: Arc::new(AtomicBool::new(false)),
            connected_clients: Arc::new(AtomicUsize::new(0)),
            events_relayed: Arc::new(AtomicU64::new(0)),
            tx,
        }
    }

    pub fn status(&self) -> BridgeStatus {
        BridgeStatus {
            url: format!("ws://127.0.0.1:{}", self.port),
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
                payload,
            })
            .unwrap_or(0)
    }
}

/// Starts the local loopback WebSocket hub (`ws://127.0.0.1:47821`) that relays
/// `SyncEvent` payloads between `crackgene` CLI, MCP servers, and the Desktop WebView,
/// while also emitting Tauri `"crackgene://sync"` events.
pub fn start_ws_bridge(app: AppHandle, state: Arc<BridgeState>) {
    let port = state.port;
    tauri::async_runtime::spawn(async move {
        let addr = format!("127.0.0.1:{}", port);
        let listener = match TcpListener::bind(&addr).await {
            Ok(l) => {
                state.listening.store(true, Ordering::Relaxed);
                l
            }
            Err(err) => {
                eprintln!(
                    "[crackgene-ws-bridge] Could not bind {} (another instance may be running): {}",
                    addr, err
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

async fn handle_client_connection(
    stream: TcpStream,
    client_id: u64,
    app: AppHandle,
    state: Arc<BridgeState>,
) {
    let ws_stream = match tokio_tungstenite::accept_async(stream).await {
        Ok(ws) => ws,
        Err(_) => return,
    };

    state.connected_clients.fetch_add(1, Ordering::Relaxed);
    let (mut ws_sender, mut ws_receiver) = ws_stream.split();
    let mut rx = state.tx.subscribe();

    // Forward broadcast messages from other clients to this WebSocket connection
    let send_task = tauri::async_runtime::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(env) => {
                    if env.sender_id == client_id {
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

                    // Relay to all other connected WebSocket clients (including apps/web App.tsx)
                    let _ = state.tx.send(BroadcastEnvelope {
                        sender_id: client_id,
                        payload: text.clone(),
                    });

                    // Also emit native Tauri event for listeners subscribing via @tauri-apps/api/event
                    let _ = app.emit("crackgene://sync", &parsed);

                    // If CLI requested `crackgene open` with focusWindow, bring main window forward
                    if parsed.get("type").and_then(|v| v.as_str()) == Some("construct.opened") {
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
    state.connected_clients.fetch_sub(1, Ordering::Relaxed);
}

/// Returns live status of the local `ws://127.0.0.1:47821` sync hub.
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
    let delivered = state.broadcast_internal(serialized);
    let _ = app.emit("crackgene://sync", &event);
    Ok(delivered)
}
