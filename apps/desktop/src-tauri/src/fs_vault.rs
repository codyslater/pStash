use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const SKIP_DIRS: &[&str] = &[".git", "node_modules", "target", ".DS_Store", "__pycache__"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub name: String,
    pub path: String,
    pub relative_path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub extension: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultFilePayload {
    pub path: String,
    pub name: String,
    pub bytes_base64: String,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

fn system_time_to_ms(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn expand_tilde(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    } else if raw == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    PathBuf::from(raw)
}

fn collect_entries(
    root: &Path,
    current: &Path,
    recursive: bool,
    depth: usize,
    out: &mut Vec<VaultEntry>,
) -> Result<(), String> {
    if depth > 12 {
        return Ok(());
    }
    let read_dir = fs::read_dir(current)
        .map_err(|e| format!("Failed to read directory {}: {}", current.display(), e))?;

    for entry_res in read_dir {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();

        if SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        // Skip dotfiles except .crackgene workspace config directory
        if name.starts_with('.') && name != ".crackgene" {
            continue;
        }

        let metadata = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = metadata.is_dir();
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");

        let extension = if is_dir {
            None
        } else if name.to_lowercase().ends_with(".cgene.json") {
            Some("cgene.json".to_string())
        } else {
            path.extension()
                .map(|ext| ext.to_string_lossy().to_lowercase())
        };

        out.push(VaultEntry {
            name,
            path: path.to_string_lossy().into_owned(),
            relative_path: rel,
            is_dir,
            size_bytes: if is_dir { 0 } else { metadata.len() },
            modified_ms: system_time_to_ms(metadata.modified()),
            extension,
        });

        if is_dir && recursive {
            let _ = collect_entries(root, &path, recursive, depth + 1, out);
        }
    }

    Ok(())
}

/// Opens a native OS folder picker for selecting a CrackGene local vault.
#[tauri::command]
pub async fn vault_pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Select CrackGene Vault Folder")
        .pick_folder(move |folder_path| {
            let resolved = folder_path.and_then(|fp| {
                fp.into_path()
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned())
            });
            let _ = tx.send(resolved);
        });

    rx.await
        .map_err(|_| "Folder picker dialog was cancelled unexpectedly".to_string())
}

/// Scans a local vault directory and returns sorted entries.
#[tauri::command]
pub fn vault_read_dir(root_path: String, recursive: Option<bool>) -> Result<Vec<VaultEntry>, String> {
    let root = expand_tilde(&root_path);
    if !root.exists() {
        return Err(format!("Vault directory does not exist: {}", root.display()));
    }
    if !root.is_dir() {
        return Err(format!("Path is not a directory: {}", root.display()));
    }

    let mut entries = Vec::new();
    collect_entries(&root, &root, recursive.unwrap_or(true), 0, &mut entries)?;
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.relative_path.to_lowercase().cmp(&b.relative_path.to_lowercase()))
    });
    Ok(entries)
}

/// Reads a single vault file and returns its base64-encoded bytes and metadata.
#[tauri::command]
pub fn vault_read_file(path: String) -> Result<VaultFilePayload, String> {
    let target = expand_tilde(&path);
    let metadata = fs::metadata(&target)
        .map_err(|e| format!("Failed to stat {}: {}", target.display(), e))?;
    if !metadata.is_file() {
        return Err(format!("Target is not a file: {}", target.display()));
    }

    let bytes =
        fs::read(&target).map_err(|e| format!("Failed to read {}: {}", target.display(), e))?;
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();

    Ok(VaultFilePayload {
        path: target.to_string_lossy().into_owned(),
        name,
        bytes_base64: BASE64.encode(&bytes),
        size_bytes: bytes.len() as u64,
        modified_ms: system_time_to_ms(metadata.modified()),
    })
}

/// Atomically writes a file to disk (write temp sibling + rename) to prevent partial writes.
/// Accepts either `bytes_base64` (binary-safe for `.dna` / `.cgene.json`) or UTF-8 `text`.
#[tauri::command]
pub fn vault_write_file(
    path: String,
    bytes_base64: Option<String>,
    text: Option<String>,
) -> Result<u64, String> {
    let target = expand_tilde(&path);
    let data: Vec<u8> = match (bytes_base64, text) {
        (Some(b64), _) => BASE64
            .decode(b64.as_bytes())
            .map_err(|e| format!("Invalid base64 payload: {}", e))?,
        (None, Some(s)) => s.into_bytes(),
        (None, None) => return Err("Either bytesBase64 or text must be provided".to_string()),
    };

    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent dir {}: {}", parent.display(), e))?;
        }
    }

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let tmp_path = target.with_file_name(format!(
        ".{}.crackgene.tmp.{}.{}",
        file_name,
        std::process::id(),
        nanos
    ));

    {
        let mut tmp_file = fs::File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp file {}: {}", tmp_path.display(), e))?;
        tmp_file
            .write_all(&data)
            .map_err(|e| format!("Failed to write temp file {}: {}", tmp_path.display(), e))?;
        let _ = tmp_file.sync_all();
    }

    if let Err(err) = fs::rename(&tmp_path, &target) {
        // On Windows, rename over an existing file can fail; fall back to replace.
        if target.exists() {
            let _ = fs::remove_file(&target);
            fs::rename(&tmp_path, &target).map_err(|e2| {
                let _ = fs::remove_file(&tmp_path);
                format!(
                    "Atomic rename failed ({} / {}) for {}",
                    err,
                    e2,
                    target.display()
                )
            })?;
        } else {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "Atomic rename failed ({}) for {}",
                err,
                target.display()
            ));
        }
    }

    Ok(data.len() as u64)
}

/// Deletes a file inside the user's vault.
#[tauri::command]
pub fn vault_delete_file(path: String) -> Result<(), String> {
    let target = expand_tilde(&path);
    if !target.exists() {
        return Ok(());
    }
    fs::remove_file(&target).map_err(|e| format!("Failed to delete {}: {}", target.display(), e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_read_scan_and_delete_roundtrip() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "crackgene_vault_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).expect("create temp vault");

        let file_path = tmp_dir.join("plasmids").join("pUC19.cgene.json");
        let payload_text = r#"{"schemaVersion":"1.0.0","name":"pUC19"}"#;

        let written = vault_write_file(
            file_path.to_string_lossy().into_owned(),
            None,
            Some(payload_text.to_string()),
        )
        .expect("atomic write");
        assert_eq!(written as usize, payload_text.len());

        let read_back =
            vault_read_file(file_path.to_string_lossy().into_owned()).expect("read back");
        let decoded = BASE64
            .decode(read_back.bytes_base64.as_bytes())
            .expect("decode base64");
        assert_eq!(String::from_utf8(decoded).unwrap(), payload_text);

        let entries = vault_read_dir(tmp_dir.to_string_lossy().into_owned(), Some(true))
            .expect("read dir");
        assert!(entries.iter().any(|e| e.name == "pUC19.cgene.json"
            && e.extension.as_deref() == Some("cgene.json")));

        vault_delete_file(file_path.to_string_lossy().into_owned()).expect("delete file");
        assert!(!file_path.exists());

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
