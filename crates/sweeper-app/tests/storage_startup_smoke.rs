//! Smoke tests for Phase 1–3 command layer additions: disk usage, ResetApp
//! preset, Large & Old Files, Space Lens and Background & Startup Items.

use std::fs;
use std::sync::atomic::AtomicBool;

use sweeper_app::commands;
use sweeper_app::state::AppContext;
use sweeper_core::testing::{write_file, FakeProcesses, FakeSpotlight, FakeTrash, Fixture, RecordingRunner};
use sweeper_core::{CommandOutput, Preset, RuleSet};

fn context(fx: &Fixture) -> AppContext {
    AppContext::new(
        fx.env.clone(),
        RuleSet::bundled(),
        Box::new(RecordingRunner::new()),
        Box::new(FakeSpotlight::default()),
        Box::new(FakeProcesses::new()),
        Box::new(FakeTrash::new(fx.tmp.path().join("Trash"))),
    )
}

#[test]
fn disk_usage_reports_positive_volume_size() {
    let fx = Fixture::new();
    let ctx = context(&fx);
    let usage = commands::disk_usage(&ctx).expect("disk usage should succeed on unix");
    assert!(usage.total > 0);
    assert!(usage.used <= usage.total);
}

#[test]
fn reset_app_preset_keeps_bundle_and_selects_leftovers() {
    let fx = Fixture::new();
    let bundle = fx.install("NotePad", "com.demo.notepad", "1.0");
    let cache = fx.lib("Caches").join("com.demo.notepad/cache.bin");
    write_file(&cache, 4_000);

    let ctx = context(&fx);
    let _ = commands::list_apps(&ctx);
    let scan = commands::scan_app(&ctx, &bundle, &AtomicBool::new(false)).unwrap();
    let reset = commands::apply_preset(scan, Preset::ResetApp);
    let plan = commands::plan_removal(&reset);

    assert!(
        plan.items.iter().all(|i| i.path != bundle),
        "ResetApp must keep the .app bundle unchecked"
    );
    assert!(!plan.items.is_empty(), "ResetApp must select app leftovers");

    let report = commands::uninstall(&ctx, &reset, &[], &mut |_| {}).unwrap();
    assert!(bundle.exists(), ".app bundle must remain on disk after ResetApp");
    assert!(!report.removal.removed.is_empty());
    assert!(
        commands::removed_apps(&ctx).unwrap().is_empty(),
        "resetting an app must not record it as uninstalled"
    );
}

#[test]
fn large_files_and_space_lens_scan_trash_and_restore_from_history() {
    let fx = Fixture::new();
    let big = fx.env.home.join("Downloads/BigInstaller.dmg");
    let small = fx.env.home.join("Documents/readme.txt");
    write_file(&big, 2_500_000);
    write_file(&small, 200);

    let ctx = context(&fx);
    let scan = commands::scan_large_files(&ctx, 1, &AtomicBool::new(false), &mut |_| {}).unwrap();
    assert_eq!(scan.files.len(), 1);
    assert_eq!(scan.files[0].name, "BigInstaller.dmg");

    let lens = commands::scan_space_lens(&ctx, None, &AtomicBool::new(false)).unwrap();
    assert!(lens.entries.iter().any(|e| e.name == "Downloads" && !e.can_trash));
    let dl_lens = commands::scan_space_lens(
        &ctx,
        Some(&fx.env.home.join("Downloads")),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(dl_lens.entries.len(), 1);
    assert!(dl_lens.entries[0].can_trash);

    assert!(commands::reveal_target(&ctx, &big).is_ok());

    let report = commands::trash_large_files(&ctx, &scan, &[big.clone()], &mut |_| {}).unwrap();
    assert_eq!(report.removed.len(), 1);
    assert!(!big.exists());

    let batches = commands::history(&ctx).unwrap();
    assert_eq!(batches.len(), 1);
    let id = batches[0].entries[0].entry.id.clone();
    let restored = commands::restore(&ctx, &[id]);
    assert!(restored[0].ok, "large file should restore cleanly from History");
    assert!(big.exists());
}

#[test]
fn startup_items_scan_toggle_and_remove() {
    let fx = Fixture::new();
    let agents = fx.lib("LaunchAgents");
    fs::create_dir_all(&agents).unwrap();
    let plist_path = agents.join("com.ghost.updater.plist");
    fs::write(
        &plist_path,
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.ghost.updater</string>
  <key>Program</key><string>/nonexistent/ghost-updater</string>
  <key>RunAtLoad</key><true/>
</dict></plist>"#,
    )
    .unwrap();

    let runner = RecordingRunner::new();
    runner.respond(
        "/bin/launchctl",
        CommandOutput {
            status: 0,
            stdout: "PID\tStatus\tLabel\n4321\t0\tcom.ghost.updater\n".into(),
            stderr: String::new(),
        },
    );
    let ctx = AppContext::new(
        fx.env.clone(),
        RuleSet::bundled(),
        Box::new(runner),
        Box::new(FakeSpotlight::default()),
        Box::new(FakeProcesses::new()),
        Box::new(FakeTrash::new(fx.tmp.path().join("Trash"))),
    );

    let scan = commands::scan_startup_items(&ctx);
    assert_eq!(scan.items.len(), 1);
    assert_eq!(scan.orphan_count, 1);
    assert_eq!(scan.running_count, 1);

    let step = commands::set_startup_enabled(&ctx, &plist_path, false).unwrap();
    assert!(step.ok);

    let report = commands::remove_startup_item(&ctx, &plist_path).unwrap();
    assert_eq!(report.removed.len(), 1);
    assert!(!plist_path.exists());
}
