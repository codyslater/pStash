//! Ephemeral Loopback OAuth 2.0 PKCE Callback Listener for Google Workspace & Notion.
//!
//! Spawns a temporary `127.0.0.1:0` (or caller-specified `redirectPort`) HTTP listener that
//! captures the OAuth redirect code returned by the user's system browser, validates the
//! CSRF `state` token, and exchanges the code + PKCE `code_verifier` for an access token.

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;

const MAX_CALLBACK_CONNECTIONS: usize = 30;
const OAUTH_TIMEOUT_SECS: u64 = 180;

static OAUTH_GENERATION: AtomicU64 = AtomicU64::new(1);
static ACTIVE_OAUTH_CANCEL: Mutex<Option<(u64, watch::Sender<bool>)>> = Mutex::new(None);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthPkceStartRequest {
    pub provider: String, // "google" | "notion"
    pub client_id: String,
    pub client_secret: Option<String>,
    pub scopes: Option<String>,
    pub redirect_port: Option<u16>,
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

struct OAuthRegistrationGuard {
    generation: u64,
}

impl Drop for OAuthRegistrationGuard {
    fn drop(&mut self) {
        if let Ok(mut guard) = ACTIVE_OAUTH_CANCEL.lock() {
            if let Some((gen, _)) = guard.as_ref() {
                if *gen == self.generation {
                    *guard = None;
                }
            }
        }
    }
}

/// Cancels any currently waiting loopback OAuth listener so its port is released immediately.
#[tauri::command]
pub fn oauth_pkce_cancel() -> bool {
    if let Ok(mut guard) = ACTIVE_OAUTH_CANCEL.lock() {
        if let Some((_, tx)) = guard.take() {
            let _ = tx.send(true);
            return true;
        }
    }
    false
}

fn register_active_oauth_listener() -> (watch::Receiver<bool>, OAuthRegistrationGuard) {
    let gen = OAUTH_GENERATION.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = watch::channel(false);
    if let Ok(mut guard) = ACTIVE_OAUTH_CANCEL.lock() {
        if let Some((_, prev_tx)) = guard.take() {
            let _ = prev_tx.send(true);
        }
        *guard = Some((gen, tx));
    }
    (rx, OAuthRegistrationGuard { generation: gen })
}

fn generate_random_urlsafe(byte_len: usize) -> Result<String, String> {
    let mut bytes = vec![0u8; byte_len];
    getrandom::getrandom(&mut bytes)
        .map_err(|e| format!("Failed to generate cryptographic random bytes: {}", e))?;
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&bytes))
}

fn compute_s256_challenge(code_verifier: &str) -> String {
    let digest = Sha256::digest(code_verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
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

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(b'%');
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn extract_request_method(request_line: &str) -> &str {
    request_line.split_whitespace().next().unwrap_or("")
}

fn extract_request_path(request_line: &str) -> &str {
    let raw_target = request_line.split_whitespace().nth(1).unwrap_or("");
    raw_target
        .split_once('?')
        .map(|(p, _)| p)
        .unwrap_or(raw_target)
}

fn parse_query_params(request_line: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let target = request_line.split_whitespace().nth(1).unwrap_or("");
    if let Some((_, query)) = target.split_once('?') {
        for pair in query.split('&') {
            if pair.is_empty() {
                continue;
            }
            if let Some((k, v)) = pair.split_once('=') {
                map.insert(percent_decode(k), percent_decode(v));
            } else {
                map.insert(percent_decode(pair), String::new());
            }
        }
    }
    map
}

fn build_callback_html_response(status_line: &str, heading: &str, detail: &str) -> String {
    let clean_status: String = status_line
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .collect();
    let safe_heading = escape_html(heading);
    let safe_detail = escape_html(detail);
    format!(
        "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><html><body style='font-family:system-ui;background:#0b0d12;color:#f1f5f9;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>{}</h2><p>{}</p></div></body></html>",
        clean_status, safe_heading, safe_detail
    )
}

async fn write_and_close(stream: &mut tokio::net::TcpStream, payload: &[u8]) {
    let _ = stream.write_all(payload).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

fn launch_system_browser(auth_url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("open")
            .arg(auth_url)
            .status()
            .map_err(|e| format!("Failed to launch macOS browser via 'open': {}", e))?;
        if !status.success() {
            return Err(format!("macOS 'open' exited with status {}", status));
        }
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", auth_url])
            .spawn()
            .map_err(|e| format!("Failed to launch Windows browser via rundll32: {}", e))?;
        Ok(())
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        std::process::Command::new("xdg-open")
            .arg(auth_url)
            .spawn()
            .map_err(|e| format!("Failed to launch Linux browser via xdg-open: {}", e))?;
        Ok(())
    }
}

/// Start an ephemeral (or configured `redirectPort`) loopback OAuth 2.0 listener, open system browser,
/// wait up to 180 seconds for `/oauth/callback`, validate CSRF state, and exchange
/// the authorization code + PKCE S256 verifier for an access token.
#[tauri::command]
pub async fn oauth_pkce_login(
    http_state: tauri::State<'_, crate::integrations::IntegrationHttpClient>,
    req: OAuthPkceStartRequest,
) -> Result<OAuthPkceResult, String> {
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider != "google" && provider != "notion" {
        return Err("Unsupported OAuth provider (expected 'google' or 'notion')".to_string());
    }
    if req.client_id.trim().is_empty() {
        return Err("OAuth Client ID is required".to_string());
    }

    // Cancel any previous stalled OAuth listener before binding
    let (mut cancel_rx, _reg_guard) = register_active_oauth_listener();
    // Yield briefly so a superseded listener task drops its TcpListener if reusing redirectPort
    tokio::task::yield_now().await;

    let requested_port = req.redirect_port.unwrap_or(0);
    let bind_addr = format!("127.0.0.1:{}", requested_port);
    let listener = TcpListener::bind(&bind_addr)
        .await
        .map_err(|e| format!("Failed to bind loopback OAuth listener on {}: {}", bind_addr, e))?;
    let port = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{}/oauth/callback", port);
    let state_nonce = generate_random_urlsafe(24)?;
    let code_verifier = generate_random_urlsafe(32)?;
    let code_challenge = compute_s256_challenge(&code_verifier);

    let auth_url = if provider == "google" {
        let scopes = req.scopes.unwrap_or_else(|| {
            "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/documents".to_string()
        });
        format!(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=S256",
            percent_encode(req.client_id.trim()),
            percent_encode(&redirect_uri),
            percent_encode(&scopes),
            percent_encode(&state_nonce),
            percent_encode(&code_challenge),
        )
    } else {
        format!(
            "https://api.notion.com/v1/oauth/authorize?client_id={}&response_type=code&owner=user&redirect_uri={}&state={}",
            percent_encode(req.client_id.trim()),
            percent_encode(&redirect_uri),
            percent_encode(&state_nonce),
        )
    };

    launch_system_browser(&auth_url)?;

    // Loop up to MAX_CALLBACK_CONNECTIONS within the 180s deadline, skipping non-GET/preflight/favicon requests
    let deadline = tokio::time::Instant::now() + Duration::from_secs(OAUTH_TIMEOUT_SECS);
    let mut auth_code: Option<String> = None;

    for _ in 0..MAX_CALLBACK_CONNECTIONS {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err("Timed out waiting for OAuth browser callback (180s)".to_string());
        }
        let remaining = deadline.saturating_duration_since(now);

        let accept_res = tokio::select! {
            changed = cancel_rx.changed() => {
                if changed.is_ok() && *cancel_rx.borrow() {
                    return Err("OAuth sign-in cancelled".to_string());
                }
                continue;
            }
            res = tokio::time::timeout(remaining, listener.accept()) => res,
        };

        let (mut stream, _) = accept_res
            .map_err(|_| "Timed out waiting for OAuth browser callback (180s)".to_string())?
            .map_err(|e| format!("OAuth callback accept error: {}", e))?;

        let read_limit = remaining.min(Duration::from_secs(10));
        let mut buf = [0u8; 8192];
        let n = match tokio::time::timeout(read_limit, stream.read(&mut buf)).await {
            Ok(Ok(n)) if n > 0 => n,
            _ => continue,
        };

        let req_str = String::from_utf8_lossy(&buf[..n]);
        let first_line = req_str.lines().next().unwrap_or("");
        let method = extract_request_method(first_line);

        if method.eq_ignore_ascii_case("OPTIONS") {
            let preflight = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n";
            write_and_close(&mut stream, preflight.as_bytes()).await;
            continue;
        }
        if !method.eq_ignore_ascii_case("GET") {
            let method_not_allowed =
                "HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, OPTIONS\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nMethod Not Allowed";
            write_and_close(&mut stream, method_not_allowed.as_bytes()).await;
            continue;
        }

        let path = extract_request_path(first_line);
        if path != "/oauth/callback" {
            let not_found =
                "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nNot Found";
            write_and_close(&mut stream, not_found.as_bytes()).await;
            continue;
        }

        let params = parse_query_params(first_line);

        if let Some(err) = params.get("error") {
            let resp = build_callback_html_response(
                "400 Bad Request",
                "Authorization Failed",
                "OAuth authorization was denied. You can close this tab and return to pStash.",
            );
            write_and_close(&mut stream, resp.as_bytes()).await;
            return Err(format!("OAuth denied: {}", err));
        }

        if params.get("state").map(|s| s.as_str()) != Some(state_nonce.as_str()) {
            let resp = build_callback_html_response(
                "400 Bad Request",
                "Invalid OAuth State",
                "State verification failed and this authorization attempt was aborted.",
            );
            write_and_close(&mut stream, resp.as_bytes()).await;
            return Err("OAuth state mismatch — possible CSRF attempt aborted".to_string());
        }

        let Some(code) = params.get("code").filter(|c| !c.is_empty()).cloned() else {
            let resp = build_callback_html_response(
                "400 Bad Request",
                "Missing Authorization Code",
                "The OAuth callback did not include an authorization code.",
            );
            write_and_close(&mut stream, resp.as_bytes()).await;
            return Err("OAuth callback did not contain an authorization code".to_string());
        };

        let ok_html = build_callback_html_response(
            "200 OK",
            "Connected to pStash",
            "You can close this tab and return to pStash.",
        );
        write_and_close(&mut stream, ok_html.as_bytes()).await;
        auth_code = Some(code);
        break;
    }

    drop(listener);

    let code = auth_code.ok_or_else(|| {
        "Did not receive a valid /oauth/callback request before connection limit".to_string()
    })?;

    let client = http_state.client();

    let resp = if provider == "google" {
        let mut form = vec![
            ("code", code),
            ("client_id", req.client_id.trim().to_string()),
            ("redirect_uri", redirect_uri.clone()),
            ("grant_type", "authorization_code".to_string()),
            ("code_verifier", code_verifier),
        ];
        if let Some(sec) = req.client_secret.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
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
    use std::collections::HashSet;

    #[test]
    fn parses_callback_query_params() {
        let params = parse_query_params("GET /oauth/callback?code=abc123&state=xyz HTTP/1.1");
        assert_eq!(params.get("code").map(|s| s.as_str()), Some("abc123"));
        assert_eq!(params.get("state").map(|s| s.as_str()), Some("xyz"));
    }

    #[test]
    fn percent_decodes_google_auth_codes_with_slashes_and_plus() {
        let params = parse_query_params(
            "GET /oauth/callback?code=4%2F0AfJohXm_abc%2Bdef%3D&state=nonce_123&scope=drive+sheets HTTP/1.1",
        );
        assert_eq!(
            params.get("code").map(|s| s.as_str()),
            Some("4/0AfJohXm_abc+def=")
        );
        assert_eq!(params.get("state").map(|s| s.as_str()), Some("nonce_123"));
        assert_eq!(params.get("scope").map(|s| s.as_str()), Some("drive sheets"));
        assert_eq!(
            extract_request_path("GET /oauth/callback?code=1 HTTP/1.1"),
            "/oauth/callback"
        );
        assert_eq!(
            extract_request_path("GET /favicon.ico HTTP/1.1"),
            "/favicon.ico"
        );
    }

    #[test]
    fn computes_rfc7636_s256_challenge() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = compute_s256_challenge(verifier);
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert_eq!(challenge.len(), 43);
        assert!(!challenge.contains('='));
        assert!(!challenge.contains('+'));
        assert!(!challenge.contains('/'));
    }

    #[test]
    fn csprng_tokens_are_unique_and_urlsafe() {
        let mut seen = HashSet::new();
        for _ in 0..32 {
            let token = generate_random_urlsafe(32).expect("csprng");
            assert_eq!(token.len(), 43);
            assert!(token
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
            assert!(seen.insert(token), "CSPRNG generated duplicate token");
        }
    }

    #[test]
    fn html_escapes_callback_response_and_cancels_prior_listener() {
        let html = build_callback_html_response(
            "400 Bad Request\r\nX-Injected: bad",
            "<script>alert(1)</script>",
            "Error & \"quote\" 'single'",
        );
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(html.contains("Error &amp; &quot;quote&quot; &#39;single&#39;"));
        assert!(html.starts_with("HTTP/1.1 400 Bad RequestX-Injected: bad\r\n"));

        let (rx1, _g1) = register_active_oauth_listener();
        assert!(!*rx1.borrow());
        let (rx2, _g2) = register_active_oauth_listener();
        assert!(*rx1.borrow(), "Prior listener should be cancelled on re-register");
        assert!(!*rx2.borrow());
        assert!(oauth_pkce_cancel());
        assert!(*rx2.borrow());
    }
}
