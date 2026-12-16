//! Ephemeral Loopback OAuth 2.0 PKCE Callback Listener for Google Workspace & Notion.
//!
//! Spawns a temporary `127.0.0.1:0` HTTP listener that captures the OAuth redirect code
//! returned by the user's system browser, validates the CSRF `state` token, and exchanges
//! the code + PKCE `code_verifier` for an access token via `reqwest`.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthPkceStartRequest {
    pub provider: String, // "google" | "notion"
    pub client_id: String,
    pub client_secret: Option<String>,
    pub scopes: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthPkceResult {
    pub provider: String,
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_in: Option<u64>,
    pub redirect_uri: String,
}

fn generate_random_urlsafe(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len];
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let mut state = now ^ 0x9E37_79B9_7F4A_7C15u128;
    for b in &mut bytes {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        *b = (state >> 56) as u8;
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&bytes)
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn parse_query_params(request_line: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let path = request_line.split_whitespace().nth(1).unwrap_or("");
    if let Some((_, query)) = path.split_once('?') {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                map.insert(k.to_string(), v.replace('+', " "));
            }
        }
    }
    map
}

/// Start an ephemeral loopback OAuth 2.0 listener, return auth URL metadata,
/// wait up to 180 seconds for callback, and exchange the authorization code for an access token.
#[tauri::command]
pub async fn oauth_pkce_login(req: OAuthPkceStartRequest) -> Result<OAuthPkceResult, String> {
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider != "google" && provider != "notion" {
        return Err("Unsupported OAuth provider (expected 'google' or 'notion')".to_string());
    }
    if req.client_id.trim().is_empty() {
        return Err("OAuth Client ID is required".to_string());
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind loopback OAuth listener: {}", e))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{}/oauth/callback", port);
    let state_nonce = generate_random_urlsafe(24);
    let code_verifier = generate_random_urlsafe(32);

    let auth_url = if provider == "google" {
        let scopes = req.scopes.unwrap_or_else(|| {
            "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents".to_string()
        });
        format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=plain",
            percent_encode(req.client_id.trim()),
            percent_encode(&redirect_uri),
            percent_encode(&scopes),
            percent_encode(&state_nonce),
            percent_encode(&code_verifier),
        )
    } else {
        format!(
            "https://api.notion.com/v1/oauth/authorize?client_id={}&response_type=code&owner=user&redirect_uri={}&state={}",
            percent_encode(req.client_id.trim()),
            percent_encode(&redirect_uri),
            percent_encode(&state_nonce),
        )
    };

    // Open default browser on macOS/Linux/Windows
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&auth_url).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", &auth_url])
            .spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&auth_url).spawn();
    }

    // Wait up to 180s for the browser redirect
    let (mut stream, _) = tokio::time::timeout(Duration::from_secs(180), listener.accept())
        .await
        .map_err(|_| "Timed out waiting for OAuth browser callback (180s)".to_string())?
        .map_err(|e| format!("OAuth callback accept error: {}", e))?;

    let mut buf = [0u8; 4096];
    let n = stream
        .read(&mut buf)
        .await
        .map_err(|e| format!("Failed reading OAuth callback: {}", e))?;
    let req_str = String::from_utf8_lossy(&buf[..n]);
    let first_line = req_str.lines().next().unwrap_or("");
    let params = parse_query_params(first_line);

    let html = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><html><body style='font-family:system-ui;background:#0b0d12;color:#f1f5f9;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>Connected to pStash</h2><p>You can close this tab and return to pStash.</p></div></body></html>";
    let _ = stream.write_all(html.as_bytes()).await;

    if let Some(err) = params.get("error") {
        return Err(format!("OAuth denied: {}", err));
    }
    if params.get("state").map(|s| s.as_str()) != Some(state_nonce.as_str()) {
        return Err("OAuth state mismatch — possible CSRF attempt aborted".to_string());
    }
    let code = params
        .get("code")
        .cloned()
        .ok_or_else(|| "OAuth callback did not contain an authorization code".to_string())?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = if provider == "google" {
        let mut form = vec![
            ("code", code),
            ("client_id", req.client_id.trim().to_string()),
            ("redirect_uri", redirect_uri.clone()),
            ("grant_type", "authorization_code".to_string()),
            ("code_verifier", code_verifier),
        ];
        if let Some(sec) = req.client_secret.filter(|s| !s.trim().is_empty()) {
            form.push(("client_secret", sec));
        }
        let encoded_form = form
            .iter()
            .map(|(k, v)| format!("{}={}", percent_encode(k), percent_encode(v)))
            .collect::<Vec<_>>()
            .join("&");
        client
            .post("https://oauth2.googleapis.com/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(encoded_form)
            .send()
            .await
            .map_err(|e| format!("Google token exchange failed: {}", e))?
    } else {
        let secret = req
            .client_secret
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "Notion Public OAuth requires client_secret for token exchange".to_string())?;
        let basic = base64::engine::general_purpose::STANDARD
            .encode(format!("{}:{}", req.client_id.trim(), secret.trim()));
        client
            .post("https://api.notion.com/v1/oauth/token")
            .header("Authorization", format!("Basic {}", basic))
            .header("Content-Type", "application/json")
            .body(
                serde_json::json!({
                    "grant_type": "authorization_code",
                    "code": code,
                    "redirect_uri": redirect_uri,
                })
                .to_string(),
            )
            .send()
            .await
            .map_err(|e| format!("Notion token exchange failed: {}", e))?
    };

    let status = resp.status();
    let body_text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("OAuth token exchange HTTP {}: {}", status.as_u16(), body_text));
    }

    let parsed: serde_json::Value =
        serde_json::from_str(&body_text).map_err(|e| format!("Invalid token JSON: {}", e))?;
    let access_token = parsed
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "OAuth response missing access_token".to_string())?
        .to_string();

    Ok(OAuthPkceResult {
        provider,
        access_token,
        refresh_token: parsed
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        expires_in: parsed.get("expires_in").and_then(|v| v.as_u64()),
        redirect_uri,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_callback_query_params() {
        let params = parse_query_params("GET /oauth/callback?code=abc123&state=xyz HTTP/1.1");
        assert_eq!(params.get("code").map(|s| s.as_str()), Some("abc123"));
        assert_eq!(params.get("state").map(|s| s.as_str()), Some("xyz"));
    }
}
