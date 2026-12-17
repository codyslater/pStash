use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::fs_vault::{canonicalize_with_ancestor, ApprovedVaultScope};

/// Tracks filesystem paths/directories explicitly approved for read-only access
/// (probed legacy app locations, OS file-open / CLI argv paths, and native file/folder picker selections).
#[derive(Clone, Default)]
pub struct ApprovedReadScope {
    roots: Arc<Mutex<Vec<PathBuf>>>,
}

impl ApprovedReadScope {
    pub fn new() -> Self {
        Self {
            roots: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn approve_path(&self, path: impl AsRef<Path>) {
        let canonical = canonicalize_with_ancestor(path.as_ref());
        if let Ok(mut guard) = self.roots.lock() {
            if !guard.iter().any(|existing| existing == &canonical) {
                guard.push(canonical);
            }
        }
    }

    pub fn approve_paths<I, P>(&self, paths: I)
    where
        I: IntoIterator<Item = P>,
        P: AsRef<Path>,
    {
        for p in paths {
            self.approve_path(p);
        }
    }

    pub fn snapshot(&self) -> Vec<PathBuf> {
        self.roots
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }
}

pub(crate) fn validate_approved_read_path(
    raw_path: &Path,
    canonical_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    if canonical_roots.is_empty() {
        return Err(
            "Access denied: no approved read locations have been authorized in this session."
                .to_string(),
        );
    }
    let canonical_target = canonicalize_with_ancestor(raw_path);
    if !canonical_roots
        .iter()
        .any(|root| canonical_target.starts_with(root))
    {
        return Err(format!(
            "Access denied: path \"{}\" is outside approved read scopes.",
            raw_path.display()
        ));
    }
    Ok(canonical_target)
}

const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB per file cap
const MAX_TOTAL_BATCH_BYTES: u64 = 128 * 1024 * 1024; // 128 MiB aggregate cap across a read batch
const DEFAULT_MAX_FILES: usize = 500;

const SUPPORTED_MIGRATION_EXTENSIONS: &[&str] = &[
    "ftrs",
    "ini",
    "plist",
    "dna",
    "rna",
    "prot",
    "gb",
    "gbk",
    "genbank",
    "gp",
    "gbff",
    "ape",
    "ma4",
    "pa4",
    "fa",
    "fasta",
    "fna",
    "fas",
    "faa",
    "embl",
    "emb",
    "dat",
    "uniprot",
    "swiss",
    "gff",
    "gff3",
    "ab1",
    "abi",
    "fsa",
    "scf",
    "ztr",
    "fastq",
    "fq",
    "gz",
    "bgz",
    "bgzf",
    "geneious",
    "xdna",
    "sbol",
    "gcg",
    "aln",
    "clustal",
    "seq",
    "sbd",
    "clc",
    "cx5",
    "cm5",
    "mv",
    "mvn",
    "cow",
    "alf",
    "xml",
    "zip",
    "csv",
    "tsv",
    "txt",
    "html",
    "htm",
    "md",
    "json",
    "pstash",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedPathInfo {
    pub source: String,
    pub kind: String,
    pub path: String,
    pub display_path: String,
    pub description: String,
    pub exists: bool,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub file_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSetupReport {
    pub platform: String,
    pub source_filter: String,
    pub probed_paths: Vec<ProbedPathInfo>,
    pub found_count: usize,
    pub total_size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationFilePayload {
    pub relative_path: String,
    pub source_path: String,
    pub bytes_base64: String,
    pub size_bytes: u64,
    pub modified_at: String,
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

fn expand_home(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(raw)
}

fn format_iso_utc(time: std::io::Result<SystemTime>) -> String {
    let secs = time
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Lightweight civil-date conversion (Howard Hinnant algorithm) without chrono dep
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        year, m, d, hour, min, sec
    )
}

fn measure_path(path: &Path) -> (bool, bool, u64, usize) {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(_) => return (false, false, 0, 0),
    };
    if meta.is_file() {
        return (true, false, meta.len(), 1);
    }
    if meta.is_dir() {
        let mut total_size = 0u64;
        let mut count = 0usize;
        if let Ok(rd) = fs::read_dir(path) {
            for entry in rd.flatten() {
                if let Ok(m) = entry.metadata() {
                    if m.is_file() {
                        total_size = total_size.saturating_add(m.len());
                        count += 1;
                    } else if m.is_dir() {
                        count += 1;
                    }
                }
            }
        }
        return (true, true, total_size, count);
    }
    (false, false, 0, 0)
}

fn push_probe(
    out: &mut Vec<ProbedPathInfo>,
    source: &str,
    kind: &str,
    path: PathBuf,
    display_path: String,
    description: &str,
) {
    let (exists, is_dir, size_bytes, file_count) = measure_path(&path);
    out.push(ProbedPathInfo {
        source: source.to_string(),
        kind: kind.to_string(),
        path: path.to_string_lossy().into_owned(),
        display_path,
        description: description.to_string(),
        exists,
        is_dir,
        size_bytes,
        file_count,
    });
}

fn discover_geneious_data_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs_found = Vec::new();
    if let Ok(rd) = fs::read_dir(home) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with("Geneious") && name.ends_with("Data") {
                if entry.metadata().map(|m| m.is_dir()).unwrap_or(false) {
                    dirs_found.push(entry.path());
                }
            }
        }
    }
    dirs_found.sort();
    dirs_found.reverse(); // Newest version first (e.g. Geneious 2025.0 Data before 2024.0)
    dirs_found
}

fn build_candidate_probes(source_filter: &str) -> Vec<ProbedPathInfo> {
    let mut out = Vec::new();
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let include = |suite: &str| source_filter == "auto" || source_filter == suite;

    // 1. SnapGene
    if include("snapgene") {
        #[cfg(target_os = "macos")]
        {
            push_probe(
                &mut out,
                "snapgene",
                "customFeatures",
                home.join("Library/Application Support/SnapGene/customCommonFeatures.ftrs"),
                "~/Library/Application Support/SnapGene/customCommonFeatures.ftrs".to_string(),
                "SnapGene Custom Common Features database",
            );
            push_probe(
                &mut out,
                "snapgene",
                "dataDir",
                home.join("Library/Application Support/SnapGene"),
                "~/Library/Application Support/SnapGene/".to_string(),
                "SnapGene Application Support directory",
            );
            push_probe(
                &mut out,
                "snapgene",
                "preferences",
                home.join(".config/GSLBiotech/SnapGene.ini"),
                "~/.config/GSLBiotech/SnapGene.ini".to_string(),
                "SnapGene Qt QSettings INI",
            );
            push_probe(
                &mut out,
                "snapgene",
                "preferences",
                home.join("Library/Preferences/com.gslbiotech.SnapGene.plist"),
                "~/Library/Preferences/com.gslbiotech.SnapGene.plist".to_string(),
                "SnapGene macOS Preferences plist",
            );
            push_probe(
                &mut out,
                "snapgene",
                "preferences",
                home.join("Library/Preferences/com.snapgene.SnapGene.plist"),
                "~/Library/Preferences/com.snapgene.SnapGene.plist".to_string(),
                "SnapGene (Dotmatics) macOS Preferences plist",
            );
            push_probe(
                &mut out,
                "snapgene",
                "collections",
                home.join("Documents/SnapGene"),
                "~/Documents/SnapGene/".to_string(),
                "SnapGene Collections & Documents folder",
            );
        }

        #[cfg(target_os = "windows")]
        {
            let appdata = dirs::config_dir().unwrap_or_else(|| home.join("AppData\\Roaming"));
            let local_appdata =
                dirs::data_local_dir().unwrap_or_else(|| home.join("AppData\\Local"));
            push_probe(
                &mut out,
                "snapgene",
                "customFeatures",
                appdata.join("SnapGene\\customCommonFeatures.ftrs"),
                "%APPDATA%\\SnapGene\\customCommonFeatures.ftrs".to_string(),
                "SnapGene Custom Common Features database",
            );
            push_probe(
                &mut out,
                "snapgene",
                "dataDir",
                appdata.join("SnapGene"),
                "%APPDATA%\\SnapGene\\".to_string(),
                "SnapGene AppData directory",
            );
            push_probe(
                &mut out,
                "snapgene",
                "dataDir",
                local_appdata.join("SnapGene"),
                "%LOCALAPPDATA%\\SnapGene\\".to_string(),
                "SnapGene LocalAppData directory",
            );
            push_probe(
                &mut out,
                "snapgene",
                "preferences",
                appdata.join("GSLBiotech\\SnapGene.ini"),
                "%APPDATA%\\GSLBiotech\\SnapGene.ini".to_string(),
                "SnapGene INI settings",
            );
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            push_probe(
                &mut out,
                "snapgene",
                "customFeatures",
                home.join(".local/share/SnapGene/customCommonFeatures.ftrs"),
                "~/.local/share/SnapGene/customCommonFeatures.ftrs".to_string(),
                "SnapGene Custom Common Features database",
            );
            push_probe(
                &mut out,
                "snapgene",
                "dataDir",
                home.join(".local/share/SnapGene"),
                "~/.local/share/SnapGene/".to_string(),
                "SnapGene data directory",
            );
            push_probe(
                &mut out,
                "snapgene",
                "preferences",
                home.join(".snapgene/SnapGene.ini"),
                "~/.snapgene/SnapGene.ini".to_string(),
                "SnapGene INI settings",
            );
            push_probe(
                &mut out,
                "snapgene",
                "preferences",
                home.join(".config/GSLBiotech/SnapGene.ini"),
                "~/.config/GSLBiotech/SnapGene.ini".to_string(),
                "SnapGene Qt QSettings INI",
            );
        }
    }

    // 2. ApE (A Plasmid Editor)
    if include("ape") {
        #[cfg(target_os = "macos")]
        {
            push_probe(
                &mut out,
                "ape",
                "dataDir",
                home.join("Library/Preferences/ApE"),
                "~/Library/Preferences/ApE/".to_string(),
                "ApE Preferences & Accessory Files (Default_Features.txt, Default_Enzymes.txt)",
            );
            push_probe(
                &mut out,
                "ape",
                "dataDir",
                home.join("Library/Application Support/ApE"),
                "~/Library/Application Support/ApE/".to_string(),
                "ApE Application Support directory",
            );
            push_probe(
                &mut out,
                "ape",
                "customFeatures",
                PathBuf::from("/Applications/ApE.app/Contents/Resources/Scripts/Accessory Files/Features/Default_Features.txt"),
                "/Applications/ApE.app/.../Default_Features.txt".to_string(),
                "ApE bundled default features",
            );
            push_probe(
                &mut out,
                "ape",
                "enzymeSets",
                PathBuf::from("/Applications/ApE.app/Contents/Resources/Scripts/Accessory Files/Enzymes/Default_Enzymes.txt"),
                "/Applications/ApE.app/.../Default_Enzymes.txt".to_string(),
                "ApE bundled default enzymes",
            );
        }

        #[cfg(target_os = "windows")]
        {
            let appdata = dirs::config_dir().unwrap_or_else(|| home.join("AppData\\Roaming"));
            push_probe(
                &mut out,
                "ape",
                "dataDir",
                appdata.join("ApE"),
                "%APPDATA%\\ApE\\".to_string(),
                "ApE AppData directory (Default_Features.txt, Default_Enzymes.txt)",
            );
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            push_probe(
                &mut out,
                "ape",
                "dataDir",
                home.join(".ApE"),
                "~/.ApE/".to_string(),
                "ApE user configuration directory",
            );
        }
    }

    // 3. Geneious Prime
    if include("geneious") {
        let found_geneious_dirs = discover_geneious_data_dirs(&home);
        if found_geneious_dirs.is_empty() {
            push_probe(
                &mut out,
                "geneious",
                "dataDir",
                home.join("Geneious 2024.0 Data"),
                "~/Geneious * Data/".to_string(),
                "Geneious Prime local workspace directory",
            );
        } else {
            for dir in found_geneious_dirs {
                let display = format!(
                    "~/{}/",
                    dir.file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| "Geneious Data".to_string())
                );
                push_probe(
                    &mut out,
                    "geneious",
                    "dataDir",
                    dir,
                    display,
                    "Geneious Prime local workspace directory",
                );
            }
        }

        #[cfg(target_os = "macos")]
        push_probe(
            &mut out,
            "geneious",
            "preferences",
            home.join("Library/Application Support/Geneious"),
            "~/Library/Application Support/Geneious/".to_string(),
            "Geneious Prime Application Support directory",
        );

        #[cfg(target_os = "windows")]
        {
            let appdata = dirs::config_dir().unwrap_or_else(|| home.join("AppData\\Roaming"));
            push_probe(
                &mut out,
                "geneious",
                "preferences",
                appdata.join("Geneious"),
                "%APPDATA%\\Geneious\\".to_string(),
                "Geneious Prime AppData directory",
            );
        }

        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        push_probe(
            &mut out,
            "geneious",
            "preferences",
            home.join(".geneious"),
            "~/.geneious/".to_string(),
            "Geneious Prime user config directory",
        );
    }

    out
}

fn probe_local_setups_sync(source: Option<String>) -> Result<DetectedSetupReport, String> {
    let source_filter = source
        .unwrap_or_else(|| "auto".to_string())
        .trim()
        .to_lowercase();
    let probed_paths = build_candidate_probes(&source_filter);
    let found_count = probed_paths.iter().filter(|p| p.exists).count();
    let total_size_bytes = probed_paths
        .iter()
        .filter(|p| p.exists)
        .map(|p| p.size_bytes)
        .sum();

    Ok(DetectedSetupReport {
        platform: current_platform().to_string(),
        source_filter,
        probed_paths,
        found_count,
        total_size_bytes,
    })
}

/// Explicit-consent OS probe for SnapGene, ApE, and Geneious Prime local installations.
/// Runs off the UI thread via `spawn_blocking` and registers discovered paths in `ApprovedReadScope`.
#[tauri::command]
pub async fn probe_local_setups(
    read_scope: State<'_, ApprovedReadScope>,
    source: Option<String>,
) -> Result<DetectedSetupReport, String> {
    let report = tokio::task::spawn_blocking(move || probe_local_setups_sync(source))
        .await
        .map_err(|e| format!("Local setup probe failed: {}", e))??;

    for probed in &report.probed_paths {
        if probed.exists {
            read_scope.approve_path(&probed.path);
        }
    }
    Ok(report)
}

/// Alias matching `MigrationWizardModal.tsx`'s `tauri.invoke("probe_legacy_apps", { source })`.
#[tauri::command]
pub async fn probe_legacy_apps(
    read_scope: State<'_, ApprovedReadScope>,
    source: Option<String>,
) -> Result<DetectedSetupReport, String> {
    probe_local_setups(read_scope, source).await
}

fn is_supported_migration_file(path: &Path) -> bool {
    let lower = path.to_string_lossy().to_lowercase();
    if lower.ends_with(".pstash.json") || lower.ends_with(".fastq.gz") || lower.ends_with(".fq.gz") {
        return true;
    }
    let ext = match path.extension() {
        Some(e) => e.to_string_lossy().to_lowercase(),
        None => return false,
    };
    SUPPORTED_MIGRATION_EXTENSIONS.contains(&ext.as_str())
}

fn read_single_migration_file(
    path: &Path,
    relative_path: String,
    total_bytes: &mut u64,
    max_total_bytes: u64,
) -> Option<MigrationFilePayload> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    if total_bytes.saturating_add(meta.len()) > max_total_bytes {
        return None;
    }

    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut bytes = fs::read(path).ok()?;

    // On macOS, convert binary plists (`bplist00`) to XML1 via `plutil` so the pure-TS parser reads them cleanly.
    #[cfg(target_os = "macos")]
    {
        let is_plist = path
            .extension()
            .map(|e| e.to_string_lossy().eq_ignore_ascii_case("plist"))
            .unwrap_or(false);
        if is_plist && bytes.starts_with(b"bplist00") {
            if let Ok(output) = std::process::Command::new("plutil")
                .args(["-convert", "xml1", "-o", "-"])
                .arg(path)
                .output()
            {
                if output.status.success() && !output.stdout.is_empty() {
                    bytes = output.stdout;
                }
            }
        }
    }

    let size_bytes = bytes.len() as u64;
    if size_bytes > MAX_FILE_BYTES || total_bytes.saturating_add(size_bytes) > max_total_bytes {
        return None;
    }
    *total_bytes = total_bytes.saturating_add(size_bytes);

    Some(MigrationFilePayload {
        relative_path,
        source_path: path.to_string_lossy().into_owned(),
        bytes_base64: BASE64.encode(&bytes),
        size_bytes,
        modified_at: format_iso_utc(meta.modified()),
    })
}

fn collect_migration_files_from_dir(
    root: &Path,
    current: &Path,
    depth: usize,
    max_files: usize,
    total_bytes: &mut u64,
    max_total_bytes: u64,
    canonical_roots: &[PathBuf],
    out: &mut Vec<MigrationFilePayload>,
) {
    if depth > 6 || out.len() >= max_files || *total_bytes >= max_total_bytes {
        return;
    }
    let rd = match fs::read_dir(current) {
        Ok(r) => r,
        Err(_) => return,
    };
    for entry in rd.flatten() {
        if out.len() >= max_files || *total_bytes >= max_total_bytes {
            break;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() {
            // Never follow symlinked directories (loop/escape risk); for files, require canonical target inside approved roots
            let Ok(canon) = fs::canonicalize(&path) else {
                continue;
            };
            if canon.is_dir() || !canonical_roots.iter().any(|r| canon.starts_with(r)) {
                continue;
            }
        }
        let Ok(canon_path) = validate_approved_read_path(&path, canonical_roots) else {
            continue;
        };
        let meta = match fs::metadata(&canon_path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.is_dir() {
            collect_migration_files_from_dir(
                root,
                &canon_path,
                depth + 1,
                max_files,
                total_bytes,
                max_total_bytes,
                canonical_roots,
                out,
            );
        } else if meta.is_file() && is_supported_migration_file(&canon_path) {
            let rel = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if let Some(payload) =
                read_single_migration_file(&canon_path, rel, total_bytes, max_total_bytes)
            {
                out.push(payload);
            }
        }
    }
}

pub fn read_migration_files_with_budget(
    paths: Vec<String>,
    max_files: Option<usize>,
    max_total_bytes: u64,
    approved_roots: &[PathBuf],
) -> Result<Vec<MigrationFilePayload>, String> {
    let canonical_roots: Vec<PathBuf> = approved_roots
        .iter()
        .map(|r| canonicalize_with_ancestor(r))
        .collect();
    let limit = max_files.unwrap_or(DEFAULT_MAX_FILES).clamp(1, 2000);
    let mut payloads = Vec::new();
    let mut total_bytes: u64 = 0;

    for raw in paths {
        if payloads.len() >= limit || total_bytes >= max_total_bytes {
            break;
        }
        let target = expand_home(&raw);
        let canon_target = validate_approved_read_path(&target, &canonical_roots)?;
        if !canon_target.exists() {
            continue;
        }
        if canon_target.is_file() {
            let rel = canon_target
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| raw.clone());
            if let Some(payload) =
                read_single_migration_file(&canon_target, rel, &mut total_bytes, max_total_bytes)
            {
                payloads.push(payload);
            }
        } else if canon_target.is_dir() {
            let root_prefix = canon_target.parent().unwrap_or(&canon_target);
            collect_migration_files_from_dir(
                root_prefix,
                &canon_target,
                0,
                limit,
                &mut total_bytes,
                max_total_bytes,
                &canonical_roots,
                &mut payloads,
            );
        }
    }

    Ok(payloads)
}

/// Reads user-confirmed migration file/folder paths off the UI thread with a 128 MiB aggregate byte budget,
/// strictly scoped to `ApprovedReadScope` (and `ApprovedVaultScope` when selected).
#[tauri::command]
pub async fn read_migration_files(
    read_scope: State<'_, ApprovedReadScope>,
    vault_scope: State<'_, ApprovedVaultScope>,
    paths: Vec<String>,
    max_files: Option<usize>,
) -> Result<Vec<MigrationFilePayload>, String> {
    let mut approved_roots = read_scope.snapshot();
    if let Some(vault_root) = vault_scope.get_root() {
        approved_roots.push(vault_root);
    }
    tokio::task::spawn_blocking(move || {
        read_migration_files_with_budget(paths, max_files, MAX_TOTAL_BATCH_BYTES, &approved_roots)
    })
    .await
    .map_err(|e| format!("Migration file read failed: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probes_known_os_paths_and_reads_files() {
        let report = probe_local_setups_sync(Some("auto".to_string())).expect("probe auto");
        assert!(!report.probed_paths.is_empty());
        assert!(report.probed_paths.iter().any(|p| p.source == "snapgene"));
        assert!(report.probed_paths.iter().any(|p| p.source == "ape"));
        assert!(report.probed_paths.iter().any(|p| p.source == "geneious"));

        let legacy_alias =
            probe_local_setups_sync(Some("snapgene".to_string())).expect("legacy alias");
        assert!(legacy_alias
            .probed_paths
            .iter()
            .all(|p| p.source == "snapgene"));

        let tmp_dir = std::env::temp_dir().join(format!(
            "pstash_migration_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).expect("create tmp dir");
        let sample_ini = tmp_dir.join("SnapGene.ini");
        fs::write(&sample_ini, "[Enzymes]\nPreferredSuppliers=NEB\n").expect("write ini");

        let files = read_migration_files_with_budget(
            vec![tmp_dir.to_string_lossy().into_owned()],
            Some(10),
            MAX_TOTAL_BATCH_BYTES,
            std::slice::from_ref(&tmp_dir),
        )
        .expect("read migration files");
        assert_eq!(files.len(), 1);
        assert!(files[0].relative_path.ends_with("SnapGene.ini"));
        let decoded = BASE64
            .decode(files[0].bytes_base64.as_bytes())
            .expect("decode b64");
        assert!(String::from_utf8(decoded).unwrap().contains("NEB"));

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn enforces_aggregate_byte_budget_across_read_batches() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "pstash_migration_budget_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir).expect("create tmp dir");

        // Write 4 files of 100 bytes each (400 bytes total); cap budget at 250 bytes -> at most 2 files read!
        let payload = "A".repeat(100);
        for i in 0..4 {
            fs::write(tmp_dir.join(format!("seq_{}.fa", i)), &payload).expect("write fa");
        }

        let files = read_migration_files_with_budget(
            vec![tmp_dir.to_string_lossy().into_owned()],
            Some(50),
            250,
            std::slice::from_ref(&tmp_dir),
        )
        .expect("budgeted read");
        assert_eq!(files.len(), 2);
        let total: u64 = files.iter().map(|f| f.size_bytes).sum();
        assert!(total <= 250);

        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn enforces_approved_read_scope_and_blocks_symlink_escapes() {
        let approved_dir = std::env::temp_dir().join(format!(
            "pstash_mig_scope_ok_{}",
            std::process::id()
        ));
        let outside_dir = std::env::temp_dir().join(format!(
            "pstash_mig_scope_out_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&approved_dir);
        let _ = fs::remove_dir_all(&outside_dir);
        fs::create_dir_all(&approved_dir).expect("create approved");
        fs::create_dir_all(&outside_dir).expect("create outside");

        let ok_file = approved_dir.join("plasmid.fa");
        let secret_file = outside_dir.join("secret.txt");
        fs::write(&ok_file, ">pUC19\nATGC\n").expect("write ok");
        fs::write(&secret_file, "TOP_SECRET_CREDENTIAL").expect("write secret");

        // Empty approved_roots rejects everything
        assert!(read_migration_files_with_budget(
            vec![ok_file.to_string_lossy().into_owned()],
            Some(10),
            MAX_TOTAL_BATCH_BYTES,
            &[],
        )
        .is_err());

        // Outside path rejected
        let scope = ApprovedReadScope::new();
        scope.approve_path(&approved_dir);
        let roots = scope.snapshot();

        assert!(read_migration_files_with_budget(
            vec![secret_file.to_string_lossy().into_owned()],
            Some(10),
            MAX_TOTAL_BATCH_BYTES,
            &roots,
        )
        .is_err());

        // Symlink inside approved_dir pointing outside is rejected directly AND skipped in dir walk
        #[cfg(unix)]
        {
            let escape_link = approved_dir.join("escape.txt");
            std::os::unix::fs::symlink(&secret_file, &escape_link).expect("symlink");

            assert!(read_migration_files_with_budget(
                vec![escape_link.to_string_lossy().into_owned()],
                Some(10),
                MAX_TOTAL_BATCH_BYTES,
                &roots,
            )
            .is_err());

            let dir_files = read_migration_files_with_budget(
                vec![approved_dir.to_string_lossy().into_owned()],
                Some(10),
                MAX_TOTAL_BATCH_BYTES,
                &roots,
            )
            .expect("dir scan should succeed while skipping escaping symlink");
            assert_eq!(dir_files.len(), 1);
            assert!(dir_files[0].relative_path.ends_with("plasmid.fa"));
        }

        let _ = fs::remove_dir_all(&approved_dir);
        let _ = fs::remove_dir_all(&outside_dir);
    }
}
