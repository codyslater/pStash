//! Ephemeral Loopback OAuth 2.0 PKCE Callback Listener for Google Workspace & Notion.
//!
//! Spawns a temporary `127.0.0.1:0` HTTP listener that captures the OAuth redirect code
//! returned by the user's system browser, validates the CSRF `state` token, and exchanges
//! the code + PKCE `code_verifier` for an access token via `reqwest`.

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const MAX_CALLBACK_CONNECTIONS: usize = 15;
const OAUTH_TIMEOUT_SECS: u64 = 180;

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
    format!(
        "HTTP/1.1 {}\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!doctype html><html><body style='font-family:system-ui;background:#0b0d12;color:#f1f5f9;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'><div style='text-align:center'><h2>{}</h2><p>{}</p></div></body></html>",
        status_line, heading, detail
    )
}

/// Start an ephemeral loopback OAuth 2.0 listener, open system browser,
/// wait up to 180 seconds for `/oauth/callback`, validate CSRF state, and exchange
/// the authorization code + PKCE S256 verifier for an access token.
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

    // Open default browser on macOS/Linux/Windows without shell metacharacter splitting
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(&auth_url).spawn();
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &auth_url])
            .spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&auth_url).spawn();
    }

    // Loop up to MAX_CALLBACK_CONNECTIONS within the 180s deadline, skipping non-callback requests like /favicon.ico
    let deadline = tokio::time::Instant::now() + Duration::from_secs(OAUTH_TIMEOUT_SECS);
    let mut auth_code: Option<String> = None;

    for _ in 0..MAX_CALLBACK_CONNECTIONS {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err("Timed out waiting for OAuth browser callback (180s)".to_string());
        }
        let remaining = deadline.saturating_duration_since(now);

        let (mut stream, _) = tokio::time::timeout(remaining, listener.accept())
            .await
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
        let path = extract_request_path(first_line);

        if path != "/oauth/callback" {
            let not_found = "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nNot Found";
            let _ = stream.write_all(not_found.as_bytes()).await;
            continue;
        }

        let params = parse_query_params(first_line);

        if let Some(err) = params.get("error") {
            let resp = build_callback_html_response(
                "400 Bad Request",
                "Authorization Failed",
                "OAuth authorization was denied. You can close this tab and return to pStash.",
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            return Err(format!("OAuth denied: {}", err));
        }

        if params.get("state").map(|s| s.as_str()) != Some(state_nonce.as_str()) {
            let resp = build_callback_html_response(
                "400 Bad Request",
                "Invalid OAuth State",
                "State verification failed and this authorization attempt was aborted.",
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            return Err("OAuth state mismatch — possible CSRF attempt aborted".to_string());
        }

        let Some(code) = params.get("code").filter(|c| !c.is_empty()).cloned() else {
            let resp = build_callback_html_response(
                "400 Bad Request",
                "Missing Authorization Code",
                "The OAuth callback did not include an authorization code.",
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            return Err("OAuth callback did not contain an authorization code".to_string());
        };

        let ok_html = build_callback_html_response(
            "200 OK",
            "Connected to pStash",
            "You can close this tab and return to pStash.",
        );
        let _ = stream.write_all(ok_html.as_bytes()).await;
        auth_code = Some(code);
        break;
    }

    let code = auth_code.ok_or_else(|| {
        "Did not receive a valid /oauth/callback request before connection limit".to_string()
    })?;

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
        // RFC 7636 Appendix B test vector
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
}
