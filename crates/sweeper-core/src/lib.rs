//! Sweeper Kit core: finds installed apps, locates the files they leave behind
//! and removes them safely. Pure Rust, offline, no network access.
//!
//! Safety model: every mutation goes through [`PathPolicy::check`], which is
//! evaluated again immediately before each removal.

pub mod admin;
pub mod catalog;
pub mod cleaner;
pub mod env;
mod fsutil;
pub mod history;
pub mod icons;
pub mod log;
pub mod orphans;
pub mod path_policy;
pub mod receipts;
pub mod remover;
pub mod rules;
pub mod scanner;
pub mod startup;
pub mod storage;
pub mod system;
pub mod uninstall;

/// Test doubles and fixtures. Enable the `testing` feature to use them from
/// other crates.
#[cfg(any(test, feature = "testing"))]
pub mod testing;

pub use admin::{
    admin_invocation, execute_manifest, is_root, parse_manifest, restore_admin_entries, run_admin,
    validate_manifest, AdminError, AdminManifest, AdminOp, AdminResult, OpResult,
    MAX_MANIFEST_BYTES, MAX_OPS,
};
pub use catalog::{compute_sizes, team_id, AppCatalog, AppInfo, AppSource};
pub use cleaner::{
    cleaner_roots, CacheScanner, CleanAction, CleanCategory, CleanCategoryRule, CleanEntry,
    CleanItemRule, CleanMode, CleanOptions, CleanPlan, CleanReport, CleanRules, CleanRulesError,
    CleanScan, Cleaner, RealToolLocator, Tool, ToolLocator,
};
pub use env::{Env, SELF_BUNDLE_ID};
pub use history::{RemovedApp, RemovedApps};
pub use icons::app_icon_data_url;
pub use log::ActionLog;
pub use orphans::{Confidence, OrphanFinder, OrphanGroup, OrphanLocation, OrphanRules, OrphanScan};
pub use path_policy::{PathPolicy, PolicyError, SystemPolicy};
pub use receipts::{find_receipts, Receipt};
pub use remover::{
    PlanItem, Progress, RemovalMode, RemovalPlan, RemovalReport, Removed, Remover, RestoreError,
    UndoBatch, UndoEntry, UndoEntryStatus, UndoLog,
};
pub use rules::{Category, Location, MatchKind, RuleSet, RulesError, Scope};
pub use scanner::{apply_preset, Group, Item, LeftoverScanner, Preset, ScanResult};
pub use startup::{
    remove_startup_item, scan_startup_items, set_startup_enabled, StartupItem, StartupScan,
    StartupScope,
};
pub use storage::{
    scan_large_files, scan_space_lens, trash_user_files, FileKind, LargeFileEntry, LargeFilesScan,
    ScanProgress, SpaceEntry, SpaceLensScan, UserFilePolicy,
};
pub use system::{
    disk_usage, full_disk_access, is_valid_bundle_id, CommandOutput, CommandRunner, DiskUsage,
    FdaStatus, Processes, RealProcesses, RealRunner, RealSpotlight, RealTrasher, RunningApp,
    Spotlight, Trasher, FDA_SETTINGS_URL,
};
pub use uninstall::{brew_zap_command, QuitOutcome, StepResult, UninstallReport, Uninstaller};
