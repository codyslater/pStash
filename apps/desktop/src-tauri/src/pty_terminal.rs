use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySpawnResult {
    pub session_id: String,
    pub shell: String,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyDataEvent {
    session_id: String,
    data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PtyExitEvent {
    session_id: String,
    code: Option<u32>,
}

struct PtySession {
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Arc<Mutex<Box<dyn ChildKiller + Send + Sync>>>,
}

pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
    next_id: AtomicU64,
}

impl Default for PtyManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PtyManager {
    pub fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
        }
    }

    pub fn kill_all(&self) {
        if let Ok(mut guard) = self.sessions.lock() {
            for (_, session) in guard.drain() {
                if let Ok(mut killer) = session.killer.lock() {
                    let _ = killer.kill();
                }
            }
        }
    }
}

fn resolve_default_shell(requested: Option<String>) -> String {
    if let Some(s) = requested {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    #[cfg(target_os = "windows")]
    {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_string())
    }

    #[cfg(target_os = "macos")]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string())
    }
}

/// Incrementally decodes UTF-8 bytes across arbitrary PTY read chunk boundaries,
/// buffering trailing incomplete multi-byte sequences in `pending` until the next chunk arrives.
pub fn decode_utf8_stream_chunk(pending: &mut Vec<u8>, incoming: &[u8]) -> String {
    if !incoming.is_empty() {
        pending.extend_from_slice(incoming);
    }
    let mut output = String::new();
    while !pending.is_empty() {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                output.push_str(valid);
                pending.clear();
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    if let Ok(prefix) = std::str::from_utf8(&pending[..valid_len]) {
                        output.push_str(prefix);
                    }
                }
                match err.error_len() {
                    Some(invalid_len) => {
                        output.push('\u{FFFD}');
                        pending.drain(..valid_len + invalid_len);
                    }
                    None => {
                        // Incomplete multi-byte UTF-8 sequence at end of chunk: retain remaining bytes
                        pending.drain(..valid_len);
                        break;
                    }
                }
            }
        }
    }
    output
}

/// Spawns a native macOS/Windows/Linux PTY shell and streams UTF-8 output chunks
/// via a single scoped Tauri `"pty://data"` and `"pty://exit"` event stream.
#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyManager>,
    cols: Option<u16>,
    rows: Option<u16>,
    cwd: Option<String>,
    shell: Option<String>,
) -> Result<PtySpawnResult, String> {
    let cols = cols.unwrap_or(100).clamp(20, 400);
    let rows = rows.unwrap_or(24).clamp(5, 160);
    let shell_cmd = resolve_default_shell(shell);

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    let mut cmd = CommandBuilder::new(&shell_cmd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("CRACKGENE_DESKTOP", "1");

    let working_dir = cwd
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(dirs::home_dir);
    if let Some(dir) = working_dir {
        cmd.cwd(dir);
    }

    let mut child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn shell '{}': {}", shell_cmd, e))?;

    // Release slave fd in parent process so reader observes EOF cleanly when child exits
    drop(pair.slave);

    let killer = child.clone_killer();
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to attach PTY reader: {}", e))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to attach PTY writer: {}", e))?;

    let id_num = state.next_id.fetch_add(1, Ordering::Relaxed);
    let session_id = format!("pty-{}", id_num);

    let session = PtySession {
        master: Arc::new(Mutex::new(pair.master)),
        writer: Arc::new(Mutex::new(writer)),
        killer: Arc::new(Mutex::new(killer)),
    };

    {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "PTY session table lock poisoned".to_string())?;
        sessions.insert(session_id.clone(), session);
    }

    let sessions_ref = Arc::clone(&state.sessions);
    let sid_reader = session_id.clone();
    let app_reader = app.clone();

    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        let mut pending_utf8: Vec<u8> = Vec::with_capacity(8);
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = decode_utf8_stream_chunk(&mut pending_utf8, &buf[..n]);
                    if !chunk.is_empty() {
                        let payload = PtyDataEvent {
                            session_id: sid_reader.clone(),
                            data: chunk,
                        };
                        let _ = app_reader.emit("pty://data", &payload);
                    }
                }
                Err(_) => break,
            }
        }

        // Flush any trailing incomplete bytes at EOF
        if !pending_utf8.is_empty() {
            let tail = String::from_utf8_lossy(&pending_utf8).into_owned();
            let payload = PtyDataEvent {
                session_id: sid_reader.clone(),
                data: tail,
            };
            let _ = app_reader.emit("pty://data", &payload);
        }

        let exit_code = child.wait().ok().map(|status| status.exit_code());
        if let Ok(mut guard) = sessions_ref.lock() {
            guard.remove(&sid_reader);
        }
        let exit_payload = PtyExitEvent {
            session_id: sid_reader.clone(),
            code: exit_code,
        };
        let _ = app_reader.emit("pty://exit", &exit_payload);
    });

    Ok(PtySpawnResult {
        session_id,
        shell: shell_cmd,
        cols,
        rows,
    })
}

/// Writes UTF-8 keystrokes or command text into an active PTY session.
#[tauri::command]
pub fn pty_write(
    state: State<'_, PtyManager>,
    session_id: String,
    data: String,
) -> Result<(), String> {
    let writer = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "PTY session table lock poisoned".to_string())?;
        let session = sessions
            .get(&session_id)
            .ok_or_else(|| format!("PTY session not found: {}", session_id))?;
        Arc::clone(&session.writer)
    };

    let mut guard = writer
        .lock()
        .map_err(|_| "PTY writer lock poisoned".to_string())?;
    guard
        .write_all(data.as_bytes())
        .map_err(|e| format!("Failed writing to PTY: {}", e))?;
    guard
        .flush()
        .map_err(|e| format!("Failed flushing PTY: {}", e))?;
    Ok(())
}

/// Resizes an active PTY session to match `xterm.js` FitAddon dimensions.
#[tauri::command]
pub fn pty_resize(
    state: State<'_, PtyManager>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let master = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "PTY session table lock poisoned".to_string())?;
        let session = sessions
            .get(&session_id)
            .ok_or_else(|| format!("PTY session not found: {}", session_id))?;
        Arc::clone(&session.master)
    };

    let guard = master
        .lock()
        .map_err(|_| "PTY master lock poisoned".to_string())?;
    guard
        .resize(PtySize {
            rows: rows.clamp(5, 160),
            cols: cols.clamp(20, 400),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Failed resizing PTY: {}", e))?;
    Ok(())
}

/// Terminates an active PTY session and cleans up its child shell process.
#[tauri::command]
pub fn pty_kill(state: State<'_, PtyManager>, session_id: String) -> Result<(), String> {
    let removed = {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|_| "PTY session table lock poisoned".to_string())?;
        sessions.remove(&session_id)
    };

    if let Some(session) = removed {
        if let Ok(mut killer) = session.killer.lock() {
            let _ = killer.kill();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_stream_decoder_preserves_multibyte_chars_split_across_reads() {
        let original = "Plasmid ─ 5'→3' · 🧬 eGFP €100";
        let bytes = original.as_bytes();
        let mut pending = Vec::new();
        let mut reconstructed = String::new();

        // Feed 1 byte at a time to split every multi-byte UTF-8 sequence across chunks
        for chunk in bytes.chunks(1) {
            reconstructed.push_str(&decode_utf8_stream_chunk(&mut pending, chunk));
        }
        assert!(pending.is_empty());
        assert_eq!(reconstructed, original);
        assert!(!reconstructed.contains('\u{FFFD}'));
    }

    #[test]
    fn utf8_stream_decoder_replaces_truly_invalid_bytes_without_stalling() {
        let mut pending = Vec::new();
        let out = decode_utf8_stream_chunk(&mut pending, b"ok\xFF\xFEend");
        assert!(pending.is_empty());
        assert_eq!(out, "ok\u{FFFD}\u{FFFD}end");
    }
}
