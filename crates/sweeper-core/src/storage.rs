//! Storage explorers: Large & Old Files scanner and Space Lens folder breakdown.
//!
//! Safety model: both tools browse the user's home folder, and any removal
//! goes through [`UserFilePolicy`] and **always** moves items to the Trash
//! (recording an [`UndoEntry`] batch so History & Restore can put them back).

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

use crate::env::Env;
use crate::fsutil::tree_size;
use crate::path_policy::PolicyError;
use crate::remover::{Progress, RemovalReport, Removed, UndoLog};
use crate::system::Trasher;

/// Maximum number of large files returned by a single scan (sorted largest first).
const MAX_LARGE_FILES: usize = 500;

/// Folders directly under `$HOME` that [`UserFilePolicy`] never allows removing.
const PROTECTED_HOME_ENTRIES: [&str; 6] = [
    "Library",
    ".Trash",
    ".ssh",
    ".gnupg",
    ".aws",
    ".kube",
];

/// Directories skipped while walking for user large files.
const WALK_SKIP_NAMES: [&str; 6] = [
    "Library",
    ".Trash",
    ".git",
    "node_modules",
    ".Spotlight-V100",
    ".fseventsd",
];

/// Resolves symlinks of the longest existing ancestor, keeping any non-existing tail.
fn canonicalize_lenient(path: &Path) -> PathBuf {
    let mut tail = Vec::new();
    let mut cur = path;
    loop {
        if let Ok(c) = fs::canonicalize(cur) {
            return tail.iter().rev().fold(c, |acc, part| acc.join(part));
        }
        match (cur.parent(), cur.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                cur = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn is_photos_library(path: &Path) -> bool {
    path.ancestors().any(|a| {
        a.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("photoslibrary"))
    })
}

fn is_package_bundle(path: &Path) -> bool {
    path.extension().is_some_and(|e| {
        e.eq_ignore_ascii_case("app")
            || e.eq_ignore_ascii_case("photoslibrary")
            || e.eq_ignore_ascii_case("musiclibrary")
            || e.eq_ignore_ascii_case("tvlibrary")
            || e.eq_ignore_ascii_case("bundle")
            || e.eq_ignore_ascii_case("framework")
    })
}

/// Gatekeeper for explicit user-file removals (Large & Old Files, Space Lens).
///
/// Permits files and folders strictly inside `$HOME` outside protected areas
/// (`~/Library`, `~/.Trash`, credentials, Photos libraries, Sweeper Kit's own
/// data, and user-protected paths).
#[derive(Debug, Clone)]
pub struct UserFilePolicy {
    home: PathBuf,
    raw_home: PathBuf,
    data_dir: PathBuf,
    denied: Vec<(PathBuf, &'static str)>,
    protected_paths: Vec<PathBuf>,
}

impl UserFilePolicy {
    pub fn new(env: &Env, protected: &[String]) -> Self {
        let home = canonicalize_lenient(&env.home);
        let data_dir = canonicalize_lenient(&env.data_dir);
        let denied = PROTECTED_HOME_ENTRIES
            .iter()
            .map(|name| (home.join(name), "protected home directory"))
            .collect();
        let mut protected_paths = Vec::new();
        for entry in protected {
            if let Some(rest) = entry.strip_prefix("~/") {
                protected_paths.push(home.join(rest));
            } else if entry.starts_with('/') {
                protected_paths.push(canonicalize_lenient(Path::new(entry)));
            }
        }
        UserFilePolicy {
            home,
            raw_home: env.home.clone(),
            data_dir,
            denied,
            protected_paths,
        }
    }

    /// Validates that `path` may be moved to the Trash as a user file.
    pub fn check(&self, path: &Path) -> Result<PathBuf, PolicyError> {
        if !path.is_absolute()
            || path
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        {
            return Err(PolicyError::OutsideAllowedRoots);
        }
        let (parent, name) = match (path.parent(), path.file_name()) {
            (Some(p), Some(n)) => (p, n),
            _ => return Err(PolicyError::OutsideAllowedRoots),
        };
        let canonical = fs::canonicalize(parent)
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    PolicyError::NotFound
                } else {
                    PolicyError::Io(e.to_string())
                }
            })?
            .join(name);
        let meta = fs::symlink_metadata(&canonical).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                PolicyError::NotFound
            } else {
                PolicyError::Io(e.to_string())
            }
        })?;

        self.check_resolved(&canonical)?;

        if meta.file_type().is_symlink() {
            let target = fs::canonicalize(&canonical).map_err(|_| PolicyError::SymlinkEscape)?;
            self.check_resolved(&target)
                .map_err(|_| PolicyError::SymlinkEscape)?;
        }
        Ok(canonical)
    }

    /// Validates that `dir` can be browsed in Space Lens (home itself or inside home).
    pub fn check_browse_dir(&self, dir: &Path) -> Result<PathBuf, PolicyError> {
        if !dir.is_absolute()
            || dir
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
        {
            return Err(PolicyError::OutsideAllowedRoots);
        }
        let canonical = fs::canonicalize(dir).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                PolicyError::NotFound
            } else {
                PolicyError::Io(e.to_string())
            }
        })?;
        if !canonical.starts_with(&self.home) {
            return Err(PolicyError::OutsideAllowedRoots);
        }
        if !canonical.is_dir() {
            return Err(PolicyError::Io("not a directory".into()));
        }
        Ok(canonical)
    }

    fn check_resolved(&self, canonical: &Path) -> Result<(), PolicyError> {
        if canonical == self.home || !canonical.starts_with(&self.home) {
            return Err(PolicyError::OutsideAllowedRoots);
        }
        if canonical.starts_with(&self.data_dir) {
            return Err(PolicyError::Denied("Sweeper Kit's own data".into()));
        }
        if is_photos_library(canonical) {
            return Err(PolicyError::Denied("Photos library".into()));
        }
        for (dir, why) in &self.denied {
            if canonical.starts_with(dir) {
                return Err(PolicyError::Denied(format!("{} ({why})", dir.display())));
            }
        }
        if self
            .protected_paths
            .iter()
            .any(|p| canonical.starts_with(p))
        {
            return Err(PolicyError::Protected);
        }
        // Never allow removing a top-level standard macOS folder itself
        // (e.g. ~/Documents, ~/Desktop) — only items inside it.
        if canonical.parent() == Some(self.home.as_path()) {
            let name = canonical.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if matches!(
                name,
                "Desktop" | "Documents" | "Downloads" | "Movies" | "Music" | "Pictures" | "Public" | "Applications"
            ) {
                return Err(PolicyError::Denied("top-level macOS folder".into()));
            }
        }
        let _ = &self.raw_home;
        Ok(())
    }
}

/// Coarse file category for filtering in Large & Old Files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileKind {
    Installer,
    Archive,
    Video,
    Audio,
    Image,
    Document,
    Other,
}

impl FileKind {
    pub fn from_path(path: &Path) -> Self {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        match ext.as_str() {
            "dmg" | "pkg" | "mpkg" | "iso" | "xip" | "img" => FileKind::Installer,
            "zip" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "7z" | "rar" | "zst" => FileKind::Archive,
            "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" | "flv" | "wmv" | "ts" => FileKind::Video,
            "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" | "aiff" => FileKind::Audio,
            "png" | "jpg" | "jpeg" | "heic" | "webp" | "gif" | "psd" | "raw" | "dng" | "cr2"
            | "nef" | "arw" | "tiff" | "tif" => FileKind::Image,
            "pdf" | "doc" | "docx" | "ppt" | "pptx" | "xls" | "xlsx" | "key" | "pages"
            | "numbers" | "epub" | "csv" | "sqlite" | "db" => FileKind::Document,
            _ => FileKind::Other,
        }
    }
}

/// One large file discovered under `$HOME`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LargeFileEntry {
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub modified: Option<u64>,
    pub accessed: Option<u64>,
    pub kind: FileKind,
}

/// Result of scanning `$HOME` for large and old files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LargeFilesScan {
    pub root: PathBuf,
    pub min_size: u64,
    pub files: Vec<LargeFileEntry>,
    pub total_size: u64,
    pub scanned_files: u64,
    pub skipped: Vec<(PathBuf, String)>,
}

/// Live progress payload for storage scans.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScanProgress {
    pub stage: String,
    pub current: String,
    pub found_bytes: u64,
    pub found_count: u64,
}

fn to_unix(t: std::io::Result<SystemTime>) -> Option<u64> {
    t.ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
}

/// Recursively scans `$HOME` for regular files at least `min_size` bytes large.
pub fn scan_large_files(
    env: &Env,
    policy: &UserFilePolicy,
    min_size: u64,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(ScanProgress),
) -> LargeFilesScan {
    let root = canonicalize_lenient(&env.home);
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    let mut scanned_files: u64 = 0;
    let mut found_bytes: u64 = 0;

    let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
    while let Some((dir, depth)) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        if depth <= 2 {
            let label = dir
                .strip_prefix(&root)
                .ok()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| format!("~/{}", p.display()))
                .unwrap_or_else(|| "~".into());
            on_progress(ScanProgress {
                stage: "large_files".into(),
                current: label,
                found_bytes,
                found_count: files.len() as u64,
            });
        }
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(e) => {
                if depth <= 2 {
                    skipped.push((dir, e.to_string()));
                }
                continue;
            }
        };
        for entry in entries.flatten() {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if WALK_SKIP_NAMES.contains(&name.as_str()) {
                continue;
            }
            // Skip hidden dot-directories directly under $HOME (.cargo, .npm, .ssh, etc.)
            if depth == 0 && name.starts_with('.') {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                if is_package_bundle(&path) {
                    continue;
                }
                stack.push((path, depth + 1));
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            scanned_files += 1;
            let size = meta.len();
            if size < min_size {
                continue;
            }
            if policy.check(&path).is_err() {
                continue;
            }
            found_bytes = found_bytes.saturating_add(size);
            files.push(LargeFileEntry {
                kind: FileKind::from_path(&path),
                name,
                size,
                modified: to_unix(meta.modified()),
                accessed: to_unix(meta.accessed()),
                path,
            });
        }
    }

    files.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.path.cmp(&b.path)));
    files.truncate(MAX_LARGE_FILES);
    let total_size = files.iter().map(|f| f.size).fold(0u64, u64::saturating_add);

    LargeFilesScan {
        root,
        min_size,
        files,
        total_size,
        scanned_files,
        skipped,
    }
}

/// One immediate child entry in a Space Lens directory view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpaceEntry {
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub is_dir: bool,
    pub can_trash: bool,
    pub modified: Option<u64>,
}

/// Storage breakdown of a single directory for Space Lens drill-down.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpaceLensScan {
    pub dir: PathBuf,
    pub home: PathBuf,
    pub parent: Option<PathBuf>,
    pub total_size: u64,
    pub entries: Vec<SpaceEntry>,
    pub skipped: Vec<(PathBuf, String)>,
}

/// Computes sizes of every immediate child of `dir` in parallel.
pub fn scan_space_lens(
    env: &Env,
    policy: &UserFilePolicy,
    dir: Option<&Path>,
    cancel: &AtomicBool,
) -> Result<SpaceLensScan, String> {
    let home = canonicalize_lenient(&env.home);
    let target = match dir {
        Some(d) => policy.check_browse_dir(d).map_err(|e| e.to_string())?,
        None => home.clone(),
    };
    let parent = if target == home {
        None
    } else {
        target
            .parent()
            .filter(|p| p.starts_with(&home))
            .map(Path::to_path_buf)
    };

    let read = fs::read_dir(&target).map_err(|e| format!("Could not read {}: {e}", target.display()))?;
    let mut raw_entries: Vec<(PathBuf, String, bool, Option<u64>)> = Vec::new();
    let mut skipped = Vec::new();

    for item in read {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(entry) = item else {
            continue;
        };
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == ".Trash" && target == home {
            continue;
        }
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) => {
                skipped.push((path, e.to_string()));
                continue;
            }
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let is_dir = meta.is_dir();
        let modified = to_unix(meta.modified());
        raw_entries.push((path, name, is_dir, modified));
    }

    let entries_found = AtomicU64::new(0);
    let mut entries: Vec<SpaceEntry> = raw_entries
        .into_par_iter()
        .filter_map(|(path, name, is_dir, modified)| {
            if cancel.load(Ordering::Relaxed) {
                return None;
            }
            let size = if is_dir {
                tree_size(&path, cancel)?
            } else {
                fs::symlink_metadata(&path).ok()?.len()
            };
            entries_found.fetch_add(1, Ordering::Relaxed);
            let can_trash = policy.check(&path).is_ok();
            Some(SpaceEntry {
                path,
                name,
                size,
                is_dir,
                can_trash,
                modified,
            })
        })
        .collect();

    entries.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)));
    let total_size = entries
        .iter()
        .map(|e| e.size)
        .fold(0u64, u64::saturating_add);

    Ok(SpaceLensScan {
        dir: target,
        home,
        parent,
        total_size,
        entries,
        skipped,
    })
}

/// Moves validated user files/folders to the Trash and records an UndoLog batch.
/// Never deletes permanently.
pub fn trash_user_files(
    policy: &UserFilePolicy,
    trasher: &dyn Trasher,
    undo: &UndoLog,
    paths: &[PathBuf],
    progress: &mut dyn FnMut(Progress),
) -> RemovalReport {
    let total = paths.len();
    let mut removed = Vec::new();
    let mut failed = Vec::new();
    let mut warnings = Vec::new();
    let batch_id = crate::remover::new_id();
    let never = AtomicBool::new(false);

    for (index, raw) in paths.iter().enumerate() {
        let canonical = match policy.check(raw) {
            Ok(p) => p,
            Err(e) => {
                failed.push((raw.clone(), e.to_string()));
                progress(Progress {
                    done: index + 1,
                    total,
                    path: raw.clone(),
                });
                continue;
            }
        };
        let size = tree_size(&canonical, &never).unwrap_or(0);
        match trasher.trash(&canonical) {
            Ok(trash_loc) => {
                if let Err(e) = undo.append(&canonical, &trash_loc, size, &batch_id) {
                    warnings.push(format!("Could not record undo entry: {e}"));
                }
                removed.push(Removed {
                    original: canonical.clone(),
                    size,
                    trash_location: Some(trash_loc),
                });
            }
            Err(e) => {
                failed.push((canonical.clone(), e.to_string()));
            }
        }
        progress(Progress {
            done: index + 1,
            total,
            path: canonical,
        });
    }

    RemovalReport {
        removed,
        failed,
        warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{write_file, FakeTrash, Fixture};

    #[test]
    fn user_file_policy_allows_home_files_and_refuses_protected_areas() {
        let fx = Fixture::new();
        let policy = UserFilePolicy::new(&fx.env, &[]);
        let movie = fx.env.home.join("Movies/clip.mp4");
        write_file(&movie, 1024);
        assert!(policy.check(&movie).is_ok());

        // Top-level standard folder itself is refused
        assert!(policy.check(&fx.env.home.join("Movies")).is_err());
        // Home itself is refused
        assert!(policy.check(&fx.env.home).is_err());
        // ~/Library and ~/.ssh are refused
        let lib_file = fx.env.home.join("Library/Caches/foo");
        write_file(&lib_file, 10);
        assert!(policy.check(&lib_file).is_err());
        let ssh_key = fx.env.home.join(".ssh/id_ed25519");
        write_file(&ssh_key, 10);
        assert!(policy.check(&ssh_key).is_err());
    }

    #[test]
    fn large_files_scan_filters_by_size_and_classifies_kinds() {
        let fx = Fixture::new();
        let dmg = fx.env.home.join("Downloads/App.dmg");
        let vid = fx.env.home.join("Movies/demo.mp4");
        let small = fx.env.home.join("Documents/notes.txt");
        let lib = fx.env.home.join("Library/Caches/huge.bin");
        write_file(&dmg, 5_000);
        write_file(&vid, 8_000);
        write_file(&small, 100);
        write_file(&lib, 9_000);

        let policy = UserFilePolicy::new(&fx.env, &[]);
        let scan = scan_large_files(
            &fx.env,
            &policy,
            2_000,
            &AtomicBool::new(false),
            &mut |_| {},
        );
        assert_eq!(scan.files.len(), 2);
        assert_eq!(scan.files[0].name, "demo.mp4");
        assert_eq!(scan.files[0].kind, FileKind::Video);
        assert_eq!(scan.files[1].name, "App.dmg");
        assert_eq!(scan.files[1].kind, FileKind::Installer);
    }

    #[test]
    fn space_lens_sorts_children_and_trashes_with_undo() {
        let fx = Fixture::new();
        let big_file = fx.env.home.join("Downloads/big.iso");
        let docs_file = fx.env.home.join("Documents/a.pdf");
        write_file(&big_file, 4_000);
        write_file(&docs_file, 500);

        let policy = UserFilePolicy::new(&fx.env, &[]);
        let home_lens =
            scan_space_lens(&fx.env, &policy, None, &AtomicBool::new(false)).unwrap();
        assert!(home_lens.parent.is_none());
        let dl = home_lens
            .entries
            .iter()
            .find(|e| e.name == "Downloads")
            .unwrap();
        assert!(dl.is_dir);
        assert!(!dl.can_trash, "top-level Downloads folder must not be trashable");
        assert_eq!(dl.size, 4_000);

        let dl_lens = scan_space_lens(
            &fx.env,
            &policy,
            Some(&fx.env.home.join("Downloads")),
            &AtomicBool::new(false),
        )
        .unwrap();
        assert!(dl_lens.parent.is_some());
        assert_eq!(dl_lens.entries.len(), 1);
        assert!(dl_lens.entries[0].can_trash);

        let trash = FakeTrash::new(fx.tmp.path().join("Trash"));
        let undo = UndoLog::for_env(&fx.env);
        let report = trash_user_files(&policy, &trash, &undo, &[big_file.clone()], &mut |_| {});
        assert_eq!(report.removed.len(), 1);
        assert!(!big_file.exists());
        assert_eq!(undo.entries().unwrap().len(), 1);
    }
}
