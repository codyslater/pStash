//! Native desktop integration commands for Notion, Google Workspace (Drive, Docs, Sheets, Slides),
//! local Google Drive for Desktop folders, and BYOK/Ollama AI endpoints.
//!
//! Security boundary:
//! - `api_proxy_request` enforces an explicit HTTPS/loopback host allowlist so the WebView can
//!   make CORS-free requests to Notion, Google APIs, LLM providers, and local Ollama without
//!   exposing an arbitrary SSRF proxy.
//! - `write_local_drive_files` validates that the target directory sits inside a detected
//!   Google Drive mount (`~/Library/CloudStorage/GoogleDrive-*` on macOS, `G:\` on Windows)
//!   and rejects path traversal components.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

const ALLOWED_HTTPS_HOSTS: &[&str] = &[
    "api.notion.com",
    "www.googleapis.com",
    "oauth2.googleapis.com",
    "sheets.googleapis.com",
    "docs.googleapis.com",
    "slides.googleapis.com",
    "api.anthropic.com",
    "api.openai.com",
    "generativelanguage.googleapis.com",
    "eutils.ncbi.nlm.nih.gov",
    "blast.ncbi.nlm.nih.gov",
    "www.addgene.org",
    "media.addgene.org",
    "rest.uniprot.org",
    "rest.ensembl.org",
    "parts.igem.org",
    "data.rcsb.org",
    "files.rcsb.org",
    "alphafold.ebi.ac.uk",
    "gggenome.dbcls.jp",
];

const ALLOWED_LOOPBACK_HOSTS: &[&str] = &["127.0.0.1", "localhost"];
const ALLOWED_LOOPBACK_PORTS: &[u16] = &[11434, 47822, 47825];

fn is_allowed_proxy_url(raw_url: &str) -> Result<url::Url, String> {
    let trimmed = raw_url.trim();
    let parsed = url::Url::parse(trimmed)
        .map_err(|e| format!("Invalid proxy URL '{}': {}", trimmed, e))?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Proxy URL must not contain embedded credentials".to_string());
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "Proxy URL is missing a host".to_string())?
        .to_ascii_lowercase();

    match parsed.scheme() {
        "https" => {
            if !ALLOWED_HTTPS_HOSTS.contains(&host.as_str()) {
                return Err(format!(
                    "Host '{}' is not on the pStash integration allowlist",
                    host
                ));
            }
            match parsed.port() {
                None | Some(443) => Ok(parsed),
                Some(port) => Err(format!(
                    "HTTPS proxy port {} is not permitted (only default 443 is allowed)",
                    port
                )),
            }
        }
        "http" => {
            if !ALLOWED_LOOPBACK_HOSTS.contains(&host.as_str()) {
                return Err(
                    "Plain HTTP proxy is restricted to localhost / 127.0.0.1".to_string(),
                );
            }
            match parsed.port() {
                Some(port) if ALLOWED_LOOPBACK_PORTS.contains(&port) => Ok(parsed),
                Some(port) => Err(format!(
                    "Plain HTTP loopback port {} is not allowed (permitted: 11434, 47822, 47825)",
                    port
                )),
                None => Err(
                    "Plain HTTP loopback proxy requires an explicit allowed port (11434, 47822, or 47825)"
                        .to_string(),
                ),
            }
        }
        scheme => Err(format!("Unsupported URL scheme '{}'", scheme)),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProxyRequest {
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProxyResponse {
    pub status: u16,
    pub ok: bool,
    pub text: String,
}

/// Allowlisted CORS-free HTTP relay for Notion, Google Workspace, BYOK LLMs, and local Ollama.
#[tauri::command]
pub async fn api_proxy_request(req: ApiProxyRequest) -> Result<ApiProxyResponse, String> {
    let parsed_url = is_allowed_proxy_url(&req.url)?;

    let redirect_policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.error("Too many redirects (maximum 5 allowed)");
        }
        if let Err(reason) = is_allowed_proxy_url(attempt.url().as_str()) {
            return attempt.error(format!("Blocked disallowed redirect target: {}", reason));
        }
        attempt.follow()
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .redirect(redirect_policy)
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {}", e))?;

    let method = reqwest::Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|_| format!("Invalid HTTP method '{}'", req.method))?;

    let mut builder = client.request(method, parsed_url.as_str());
    if let Some(headers) = req.headers {
        for (k, v) in headers {
            builder = builder.header(k, v);
        }
    }
    if let Some(body) = req.body {
        builder = builder.body(body);
    }

    let resp = builder
        .send()
        .await
        .map_err(|e| format!("Integration request failed: {}", e))?;

    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read response body: {}", e))?;

    Ok(ApiProxyResponse { status, ok, text })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGoogleDriveFolder {
    pub account: String,
    pub label: String,
    pub path: String,
    pub kind: String,
}

fn collect_google_drive_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = dirs::home_dir() {
            let cloud = home.join("Library").join("CloudStorage");
            if let Ok(entries) = fs::read_dir(&cloud) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name.starts_with("GoogleDrive-") && entry.path().is_dir() {
                        roots.push(entry.path());
                    }
                }
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        for drive in ["G:\\", "H:\\"] {
            let p = PathBuf::from(drive);
            if p.join("My Drive").is_dir() || p.join("Shared drives").is_dir() {
                roots.push(p);
            }
        }
    }
    roots
}

/// Detect mounted Google Drive for Desktop folders (My Drive + Shared Drives) for zero-OAuth sync.
#[tauri::command]
pub fn detect_google_drive_folders() -> Vec<LocalGoogleDriveFolder> {
    let mut folders = Vec::new();
    for root in collect_google_drive_roots() {
        let dir_name = root
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "GoogleDrive".to_string());
        let account = dir_name
            .strip_prefix("GoogleDrive-")
            .unwrap_or(&dir_name)
            .to_string();

        let my_drive = root.join("My Drive");
        if my_drive.is_dir() {
            folders.push(LocalGoogleDriveFolder {
                account: account.clone(),
                label: format!("My Drive ({})", account),
                path: my_drive.to_string_lossy().into_owned(),
                kind: "my_drive".to_string(),
            });
        }

        let shared = root.join("Shared drives");
        if let Ok(entries) = fs::read_dir(&shared) {
            for entry in entries.flatten() {
                if entry.path().is_dir() {
                    let sd_name = entry.file_name().to_string_lossy().into_owned();
                    folders.push(LocalGoogleDriveFolder {
                        account: account.clone(),
                        label: format!("Shared Drive: {}", sd_name),
                        path: entry.path().to_string_lossy().into_owned(),
                        kind: "shared_drive".to_string(),
                    });
                }
            }
        }
    }
    folders
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDriveFilePayload {
    pub file_name: String,
    pub content_utf8: Option<String>,
    pub content_base64: Option<String>,
}

fn is_safe_filename(name: &str) -> bool {
    if name.trim().is_empty() || name.len() > 200 {
        return false;
    }
    let p = Path::new(name);
    let mut count = 0;
    for comp in p.components() {
        match comp {
            Component::Normal(_) => count += 1,
            _ => return false,
        }
    }
    count == 1
}

/// Write exported construct / report files into a mounted Google Drive for Desktop subfolder.
#[tauri::command]
pub fn write_local_drive_files(
    folder_path: String,
    subfolder_name: Option<String>,
    files: Vec<LocalDriveFilePayload>,
) -> Result<Vec<String>, String> {
    let base = PathBuf::from(&folder_path);
    let canon_base = fs::canonicalize(&base)
        .map_err(|e| format!("Google Drive folder not accessible: {}", e))?;

    let valid_roots: Vec<PathBuf> = collect_google_drive_roots()
        .into_iter()
        .filter_map(|r| fs::canonicalize(r).ok())
        .collect();

    if !valid_roots.iter().any(|r| canon_base.starts_with(r)) {
        return Err(
            "Target directory must be inside a detected Google Drive for Desktop folder"
                .to_string(),
        );
    }

    let target_dir = if let Some(sub) = subfolder_name.filter(|s| !s.trim().is_empty()) {
        if !is_safe_filename(&sub) {
            return Err("Invalid subfolder name".to_string());
        }
        let d = canon_base.join(sub);
        if let Ok(meta) = fs::symlink_metadata(&d) {
            if meta.file_type().is_symlink() {
                return Err("Refusing to write into symlinked subfolder".to_string());
            }
        }
        fs::create_dir_all(&d).map_err(|e| format!("Failed to create folder: {}", e))?;
        let canon_sub =
            fs::canonicalize(&d).map_err(|e| format!("Subfolder not accessible: {}", e))?;
        if !valid_roots.iter().any(|r| canon_sub.starts_with(r)) {
            return Err("Subfolder resolved outside Google Drive root".to_string());
        }
        canon_sub
    } else {
        canon_base
    };

    let mut written = Vec::new();
    for file in files {
        if !is_safe_filename(&file.file_name) {
            return Err(format!("Unsafe file name '{}'", file.file_name));
        }
        let out_path = target_dir.join(&file.file_name);
        if let Ok(meta) = fs::symlink_metadata(&out_path) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Refusing to overwrite symlink '{}'",
                    file.file_name
                ));
            }
        }
        if let Some(b64) = file.content_base64 {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(b64)
                .map_err(|e| format!("Invalid base64 payload: {}", e))?;
            fs::write(&out_path, bytes).map_err(|e| format!("Failed writing file: {}", e))?;
        } else if let Some(text) = file.content_utf8 {
            fs::write(&out_path, text.as_bytes())
                .map_err(|e| format!("Failed writing file: {}", e))?;
        } else {
            return Err(format!("File '{}' missing content", file.file_name));
        }
        written.push(out_path.to_string_lossy().into_owned());
    }

    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_proxy_allowlist() {
        assert!(is_allowed_proxy_url("https://api.notion.com/v1/users/me").is_ok());
        assert!(is_allowed_proxy_url("https://api.notion.com:443/v1/users/me").is_ok());
        assert!(is_allowed_proxy_url("https://www.googleapis.com/drive/v3/files").is_ok());
        assert!(is_allowed_proxy_url("https://sheets.googleapis.com/v4/spreadsheets").is_ok());
        assert!(is_allowed_proxy_url("https://api.anthropic.com/v1/messages").is_ok());
        assert!(is_allowed_proxy_url("https://gggenome.dbcls.jp/hg38/3/nogap/ACGT.json").is_ok());
        assert!(is_allowed_proxy_url("http://127.0.0.1:11434/api/chat").is_ok());
        assert!(is_allowed_proxy_url("http://localhost:47822/health").is_ok());
        assert!(is_allowed_proxy_url("http://127.0.0.1:47825/health").is_ok());
        assert!(is_allowed_proxy_url("https://evil.example.com/steal").is_err());
        assert!(is_allowed_proxy_url("http://api.notion.com/v1/users/me").is_err());
    }

    #[test]
    fn rejects_ssrf_url_parsing_and_port_bypasses() {
        assert!(is_allowed_proxy_url("https://attacker.example?@api.notion.com").is_err());
        assert!(is_allowed_proxy_url("https://attacker.example#@api.notion.com").is_err());
        assert!(is_allowed_proxy_url("https://user:pass@api.notion.com/v1/users/me").is_err());
        assert!(is_allowed_proxy_url("https://user@api.notion.com/v1/users/me").is_err());
        assert!(is_allowed_proxy_url("https://api.notion.com:8443/v1/users/me").is_err());
        assert!(is_allowed_proxy_url("http://127.0.0.1:22/").is_err());
        assert!(is_allowed_proxy_url("http://127.0.0.1/").is_err());
        assert!(is_allowed_proxy_url("http://localhost:6379/").is_err());
        assert!(is_allowed_proxy_url("file:///etc/passwd").is_err());
    }
}
