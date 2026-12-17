//! Strict `pstash://open?...` deep-link validation, startup queuing, and runtime dispatch.

use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use url::Url;

const MAX_DEEP_LINK_LEN: usize = 2048;
const MAX_PARAM_LEN: usize = 256;
const ALLOWED_VIEWS: &[&str] = &["split", "map", "sequence", "notebook"];
const ALLOWED_TABS: &[&str] = &[
    "features",
    "enzymes",
    "primers",
    "verify",
    "crispr",
    "codon",
    "gel",
    "protein",
    "history",
];
const DEEP_LINK_DEDUP_WINDOW: Duration = Duration::from_millis(500);

static RECENT_DEEP_LINKS: OnceLock<Mutex<Vec<(String, Instant)>>> = OnceLock::new();

/// Validated read-only navigation target extracted from a `pstash://open?...` URL.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeepLinkPayload {
    pub construct: Option<String>,
    pub view: Option<String>,
    pub feature: Option<String>,
    pub range_start: Option<usize>,
    pub range_end: Option<usize>,
    pub wraps_origin: bool,
    pub tab: Option<String>,
    pub entity: Option<String>,
    pub note: Option<String>,
}

/// Thread-safe queue of validated deep-link URLs captured before the WebView drains them.
#[derive(Default)]
pub struct PendingDeepLinks(Mutex<Vec<String>>);

impl PendingDeepLinks {
    /// Validate and append unique deep-link URLs to the pending queue.
    pub fn push_urls(&self, urls: Vec<String>) {
        if urls.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.0.lock() {
            for raw in urls {
                let trimmed = raw.trim();
                if parse_pstash_deep_link(trimmed).is_some() {
                    let owned = trimmed.to_string();
                    if !guard.contains(&owned) {
                        guard.push(owned);
                    }
                }
            }
        }
    }

    /// Return and clear all queued deep-link URLs.
    pub fn drain(&self) -> Vec<String> {
        self.0
            .lock()
            .map(|mut guard| std::mem::take(&mut *guard))
            .unwrap_or_default()
    }
}

/// Returns and clears any `pstash://open?...` deep links queued at launch or before WebView mount.
#[tauri::command]
pub fn get_pending_deep_links(state: State<'_, PendingDeepLinks>) -> Vec<String> {
    state.drain()
}

fn has_unsafe_control_or_angle(value: &str) -> bool {
    value
        .chars()
        .any(|c| c == '\0' || c == '\r' || c == '\n' || c == '<' || c == '>' || c.is_control())
}

fn sanitize_short_param(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > MAX_PARAM_LEN
        || has_unsafe_control_or_angle(trimmed)
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn parse_range_param(raw: &str) -> Option<(usize, usize, bool)> {
    let trimmed = raw.trim();
    let (start_str, end_str) = trimmed.split_once("..")?;
    if start_str.is_empty()
        || end_str.is_empty()
        || start_str.len() > 9
        || end_str.len() > 9
        || !start_str.bytes().all(|b| b.is_ascii_digit())
        || !end_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let start = start_str.parse::<usize>().ok()?;
    let end = end_str.parse::<usize>().ok()?;
    Some((start, end, start > end))
}

fn authority_has_userinfo_or_port(trimmed_url: &str) -> bool {
    let Some((_, after_scheme)) = trimmed_url.split_once("://") else {
        return false;
    };
    let authority = after_scheme
        .split(&['/', '?', '#'][..])
        .next()
        .unwrap_or("");
    authority.contains('@') || authority.contains(':')
}

/// Strictly validate and parse a `pstash://open?...` URL for read-only UI navigation.
///
/// Rejects unknown schemes, userinfo, ports, non-`open` hosts/paths, path traversal,
/// control characters/CRLF, oversized URLs, and unknown or malformed query parameters.
pub fn parse_pstash_deep_link(raw_url: &str) -> Option<DeepLinkPayload> {
    if raw_url
        .chars()
        .any(|c| c == '\0' || c == '\r' || c == '\n' || c.is_control())
    {
        return None;
    }
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DEEP_LINK_LEN {
        return None;
    }

    let parsed = Url::parse(trimmed).ok()?;
    if !parsed.scheme().eq_ignore_ascii_case("pstash") || parsed.cannot_be_a_base() {
        return None;
    }
    if !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
        || authority_has_userinfo_or_port(trimmed)
    {
        return None;
    }

    let path = parsed.path();
    if path.contains("..") || path.contains('\\') {
        return None;
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let path_clean = path.trim_start_matches('/').to_ascii_lowercase();
    let is_open_action =
        (host == "open" && path_clean.is_empty()) || (host.is_empty() && path_clean == "open");
    if !is_open_action {
        return None;
    }

    let mut construct: Option<String> = None;
    let mut id_fallback: Option<String> = None;
    let mut view: Option<String> = None;
    let mut feature: Option<String> = None;
    let mut range_start: Option<usize> = None;
    let mut range_end: Option<usize> = None;
    let mut wraps_origin = false;
    let mut tab: Option<String> = None;
    let mut entity: Option<String> = None;
    let mut note: Option<String> = None;

    for (key, value) in parsed.query_pairs() {
        let key_lower = key.trim().to_ascii_lowercase();
        match key_lower.as_str() {
            "construct" => construct = Some(sanitize_short_param(&value)?),
            "id" => id_fallback = Some(sanitize_short_param(&value)?),
            "feature" => feature = Some(sanitize_short_param(&value)?),
            "entity" => entity = Some(sanitize_short_param(&value)?),
            "note" => note = Some(sanitize_short_param(&value)?),
            "view" => {
                let candidate = value.trim().to_ascii_lowercase();
                if !ALLOWED_VIEWS.contains(&candidate.as_str()) {
                    return None;
                }
                view = Some(candidate);
            }
            "tab" => {
                let candidate = value.trim().to_ascii_lowercase();
                if !ALLOWED_TABS.contains(&candidate.as_str()) {
                    return None;
                }
                tab = Some(candidate);
            }
            "range" => {
                let (s, e, wraps) = parse_range_param(&value)?;
                range_start = Some(s);
                range_end = Some(e);
                wraps_origin = wraps;
            }
            _ => return None,
        }
    }

    if construct.is_none() {
        construct = id_fallback;
    }

    if construct.is_none()
        && view.is_none()
        && feature.is_none()
        && range_start.is_none()
        && tab.is_none()
        && entity.is_none()
        && note.is_none()
    {
        view = Some("split".to_string());
    }

    Some(DeepLinkPayload {
        construct,
        view,
        feature,
        range_start,
        range_end,
        wraps_origin,
        tab,
        entity,
        note,
    })
}

/// Filter CLI arguments to validated, unique `pstash://open?...` deep-link URLs.
pub fn collect_cli_deep_links_from<I, S>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = Vec::new();
    for arg in args {
        let raw = arg.as_ref().trim();
        if raw.is_empty() || raw.starts_with('-') {
            continue;
        }
        if parse_pstash_deep_link(raw).is_some() {
            let owned = raw.to_string();
            if !out.contains(&owned) {
                out.push(owned);
            }
        }
    }
    out
}

/// Collect validated `pstash://open?...` deep links passed via CLI argv at process launch.
pub fn collect_cli_deep_links() -> Vec<String> {
    collect_cli_deep_links_from(std::env::args().skip(1))
}

fn filter_fresh_valid_deep_links(urls: Vec<String>) -> Vec<String> {
    let valid: Vec<String> = urls
        .into_iter()
        .filter_map(|raw| {
            let trimmed = raw.trim();
            parse_pstash_deep_link(trimmed).map(|_| trimmed.to_string())
        })
        .collect();
    if valid.is_empty() {
        return valid;
    }

    let now = Instant::now();
    let cache = RECENT_DEEP_LINKS.get_or_init(|| Mutex::new(Vec::new()));
    let Ok(mut guard) = cache.lock() else {
        return valid;
    };
    guard.retain(|(_, ts)| now.saturating_duration_since(*ts) < DEEP_LINK_DEDUP_WINDOW);

    let mut fresh = Vec::new();
    for url in valid {
        if !guard.iter().any(|(existing, _)| existing == &url) && !fresh.contains(&url) {
            guard.push((url.clone(), now));
            fresh.push(url);
        }
    }
    fresh
}

/// Validate incoming deep-link URLs, queue them in `PendingDeepLinks`,
/// emit `"pstash://deep-link"`, and unminimize + focus the main window.
pub fn handle_incoming_deep_links(app_handle: &AppHandle, urls: Vec<String>) -> bool {
    let fresh = filter_fresh_valid_deep_links(urls);
    if fresh.is_empty() {
        return false;
    }
    app_handle
        .state::<PendingDeepLinks>()
        .push_urls(fresh.clone());
    let _ = app_handle.emit("pstash://deep-link", &fresh);
    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_full_navigation_deep_link() {
        let parsed = parse_pstash_deep_link(
            "pstash://open?construct=pUC19&view=split&feature=AmpR&range=1629..2489&tab=verify&entity=ent_42&note=clone-notes",
        )
        .expect("valid deep link should parse");

        assert_eq!(
            parsed,
            DeepLinkPayload {
                construct: Some("pUC19".to_string()),
                view: Some("split".to_string()),
                feature: Some("AmpR".to_string()),
                range_start: Some(1629),
                range_end: Some(2489),
                wraps_origin: false,
                tab: Some("verify".to_string()),
                entity: Some("ent_42".to_string()),
                note: Some("clone-notes".to_string()),
            }
        );
    }

    #[test]
    fn parses_bare_open_triple_slash_origin_wrapping_and_id_alias() {
        let bare = parse_pstash_deep_link("pstash://open").expect("bare open should parse");
        assert_eq!(bare.view.as_deref(), Some("split"));
        assert_eq!(bare.construct, None);

        let wrapped =
            parse_pstash_deep_link("pstash:///open?id=pAAV-GFP&view=MAP&range=2500..120&tab=CRISPR")
                .expect("triple-slash and origin-wrapping range should parse");
        assert_eq!(wrapped.construct.as_deref(), Some("pAAV-GFP"));
        assert_eq!(wrapped.view.as_deref(), Some("map"));
        assert_eq!(wrapped.range_start, Some(2500));
        assert_eq!(wrapped.range_end, Some(120));
        assert!(wrapped.wraps_origin);
        assert_eq!(wrapped.tab.as_deref(), Some("crispr"));
    }

    #[test]
    fn rejects_unsafe_schemes_userinfo_ports_and_non_open_hosts() {
        assert_eq!(parse_pstash_deep_link("javascript:alert(1)"), None);
        assert_eq!(
            parse_pstash_deep_link("https://evil.example/open?construct=pUC19"),
            None
        );
        assert_eq!(parse_pstash_deep_link("pstash://exec?cmd=rm"), None);
        assert_eq!(
            parse_pstash_deep_link("pstash://open/evil?construct=pUC19"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open/../etc/passwd?construct=pUC19"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://user:pass@open?construct=pUC19"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://@open?construct=pUC19"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open:8080?construct=pUC19"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open:?construct=pUC19"),
            None
        );
        assert_eq!(parse_pstash_deep_link("pstash:open?construct=pUC19"), None);
    }

    #[test]
    fn rejects_crlf_invalid_params_and_oversized_urls() {
        assert_eq!(
            parse_pstash_deep_link("pstash://open?construct=bad\r\ninject"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?construct=bad%0d%0ainject"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?construct=%3Cscript%3E"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?view=shell"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?tab=terminal"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?range=-1..100"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?range=1..1000000000"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?unknown=1"),
            None
        );
        assert_eq!(
            parse_pstash_deep_link("pstash://open?construct="),
            None
        );

        let long_param = "A".repeat(257);
        assert_eq!(
            parse_pstash_deep_link(&format!("pstash://open?construct={long_param}")),
            None
        );

        let oversized_url = format!("pstash://open?construct=pUC19&note={}", "a".repeat(2040));
        assert!(oversized_url.len() > MAX_DEEP_LINK_LEN);
        assert_eq!(parse_pstash_deep_link(&oversized_url), None);
    }

    #[test]
    fn queues_and_drains_only_valid_unique_pending_links() {
        let state = PendingDeepLinks::default();
        state.push_urls(vec![
            "javascript:alert(1)".to_string(),
            "pstash://exec?cmd=whoami".to_string(),
            "pstash://open?construct=pUC19&view=map".to_string(),
            "pstash://open?construct=pUC19&view=map".to_string(),
            "  pstash://open?construct=pBR322&tab=features  ".to_string(),
        ]);

        let drained = state.drain();
        assert_eq!(
            drained,
            vec![
                "pstash://open?construct=pUC19&view=map".to_string(),
                "pstash://open?construct=pBR322&tab=features".to_string(),
            ]
        );
        assert!(state.drain().is_empty());
    }

    #[test]
    fn collects_valid_cli_deep_links_filtering_flags_and_invalid_urls() {
        let links = collect_cli_deep_links_from([
            "--verbose",
            "/tmp/plasmid.gb",
            "pstash://exec?cmd=rm",
            "pstash://open?construct=pUC19&view=sequence",
            "pstash://open?construct=pUC19&view=sequence",
            "https://example.org",
        ]);
        assert_eq!(
            links,
            vec!["pstash://open?construct=pUC19&view=sequence".to_string()]
        );
    }
}
