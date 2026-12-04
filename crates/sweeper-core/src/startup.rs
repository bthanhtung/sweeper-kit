//! Background & startup items manager: inspects `LaunchAgents` and
//! `LaunchDaemons`, detects orphaned entries whose binary/app is gone, and
//! safely enables, disables, or trashes user-owned agents.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::catalog::AppInfo;
use crate::env::Env;
use crate::path_policy::PathPolicy;
use crate::remover::{PlanItem, RemovalMode, RemovalPlan, RemovalReport, Remover, UndoLog};
use crate::system::{CommandRunner, Trasher};
use crate::uninstall::StepResult;

/// Scope of a LaunchAgent or LaunchDaemon plist.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StartupScope {
    UserAgent,
    SystemAgent,
    SystemDaemon,
}

/// One discovered LaunchAgent / LaunchDaemon entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartupItem {
    pub id: String,
    pub label: String,
    pub path: PathBuf,
    pub scope: StartupScope,
    pub program: Option<String>,
    pub run_at_load: bool,
    pub keep_alive: bool,
    pub disabled: bool,
    pub loaded: bool,
    pub pid: Option<i32>,
    pub app_name: Option<String>,
    pub is_orphan: bool,
    pub can_toggle: bool,
    pub can_remove: bool,
}

/// Full result of scanning LaunchAgents and LaunchDaemons.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartupScan {
    pub items: Vec<StartupItem>,
    pub running_count: usize,
    pub orphan_count: usize,
}

/// Parses `launchctl list` stdout into `label -> Option<pid>`.
fn parse_launchctl_list(stdout: &str) -> HashMap<String, Option<i32>> {
    let mut map = HashMap::new();
    for line in stdout.lines().skip(1) {
        let mut parts = line.split_whitespace();
        let Some(pid_col) = parts.next() else {
            continue;
        };
        let _status = parts.next();
        let Some(label) = parts.next() else {
            continue;
        };
        let pid = pid_col.parse::<i32>().ok();
        map.insert(label.to_string(), pid);
    }
    map
}

#[cfg(unix)]
fn current_uid() -> u32 {
    unsafe { libc::geteuid() }
}

#[cfg(not(unix))]
fn current_uid() -> u32 {
    0
}

/// Scans user and system LaunchAgents/LaunchDaemons (skipping `com.apple.*`).
pub fn scan_startup_items(
    env: &Env,
    runner: &dyn CommandRunner,
    installed: &[AppInfo],
) -> StartupScan {
    let loaded_map = runner
        .run("/bin/launchctl", &["list"])
        .ok()
        .filter(|o| o.success())
        .map(|o| parse_launchctl_list(&o.stdout))
        .unwrap_or_default();

    let dirs = [
        (env.library().join("LaunchAgents"), StartupScope::UserAgent),
        (
            env.system_root.join("Library/LaunchAgents"),
            StartupScope::SystemAgent,
        ),
        (
            env.system_root.join("Library/LaunchDaemons"),
            StartupScope::SystemDaemon,
        ),
    ];

    let mut items = Vec::new();
    for (dir, scope) in dirs {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("plist"))
            {
                continue;
            }
            let Some(file_stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if file_stem.starts_with("com.apple.") {
                continue;
            }
            let parsed = parse_plist(&path, file_stem);
            if parsed.label.starts_with("com.apple.") {
                continue;
            }
            let (loaded, pid) = match loaded_map.get(&parsed.label) {
                Some(&p) => (true, p),
                None => (false, None),
            };
            let app_name = match_app(&parsed.label, parsed.program.as_deref(), installed);
            let missing_binary = parsed
                .program
                .as_deref()
                .filter(|p| p.starts_with('/'))
                .is_some_and(|p| !Path::new(p).exists());
            let is_orphan = missing_binary && app_name.is_none();
            let is_user = scope == StartupScope::UserAgent;

            items.push(StartupItem {
                id: path.display().to_string(),
                label: parsed.label,
                path,
                scope,
                program: parsed.program,
                run_at_load: parsed.run_at_load,
                keep_alive: parsed.keep_alive,
                disabled: parsed.disabled,
                loaded,
                pid,
                app_name,
                is_orphan,
                can_toggle: is_user,
                can_remove: is_user,
            });
        }
    }

    // Orphans first, then running, then user agents before system items, then label.
    items.sort_by(|a, b| {
        b.is_orphan
            .cmp(&a.is_orphan)
            .then_with(|| b.loaded.cmp(&a.loaded))
            .then_with(|| (a.scope as u8).cmp(&(b.scope as u8)))
            .then_with(|| a.label.to_lowercase().cmp(&b.label.to_lowercase()))
    });

    let running_count = items.iter().filter(|i| i.loaded).count();
    let orphan_count = items.iter().filter(|i| i.is_orphan).count();

    StartupScan {
        items,
        running_count,
        orphan_count,
    }
}

struct ParsedPlist {
    label: String,
    program: Option<String>,
    run_at_load: bool,
    keep_alive: bool,
    disabled: bool,
}

fn parse_plist(path: &Path, fallback_label: &str) -> ParsedPlist {
    let dict = plist::Value::from_file(path)
        .ok()
        .and_then(|v| v.into_dictionary());
    let Some(dict) = dict else {
        return ParsedPlist {
            label: fallback_label.to_string(),
            program: None,
            run_at_load: false,
            keep_alive: false,
            disabled: false,
        };
    };
    let label = dict
        .get("Label")
        .and_then(|v| v.as_string())
        .map(str::to_owned)
        .unwrap_or_else(|| fallback_label.to_string());
    let program = dict
        .get("Program")
        .and_then(|v| v.as_string())
        .map(str::to_owned)
        .or_else(|| {
            dict.get("ProgramArguments")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.first())
                .and_then(|v| v.as_string())
                .map(str::to_owned)
        });
    let run_at_load = dict
        .get("RunAtLoad")
        .and_then(|v| v.as_boolean())
        .unwrap_or(false);
    let keep_alive = match dict.get("KeepAlive") {
        Some(plist::Value::Boolean(b)) => *b,
        Some(plist::Value::Dictionary(_)) => true,
        _ => false,
    };
    let disabled = dict
        .get("Disabled")
        .and_then(|v| v.as_boolean())
        .unwrap_or(false);

    ParsedPlist {
        label,
        program,
        run_at_load,
        keep_alive,
        disabled,
    }
}

fn match_app(label: &str, program: Option<&str>, installed: &[AppInfo]) -> Option<String> {
    let lower_label = label.to_ascii_lowercase();
    for app in installed {
        let bid = app.bundle_id.to_ascii_lowercase();
        if lower_label == bid || lower_label.starts_with(&format!("{bid}.")) {
            return Some(app.name.clone());
        }
        if let Some(prog) = program {
            let app_prefix = app.path.to_string_lossy();
            if prog.starts_with(app_prefix.as_ref()) {
                return Some(app.name.clone());
            }
        }
    }
    None
}

/// Validates that `path` is a `.plist` directly inside `~/Library/LaunchAgents`.
fn validate_user_agent_plist(env: &Env, policy: &PathPolicy, path: &Path) -> Result<PathBuf, String> {
    let canonical = policy.check(path).map_err(|e| e.to_string())?;
    let agents_dir = fs::canonicalize(env.library().join("LaunchAgents"))
        .unwrap_or_else(|_| env.library().join("LaunchAgents"));
    if canonical.parent() != Some(agents_dir.as_path())
        || !canonical
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("plist"))
    {
        return Err("Only user LaunchAgents (.plist) can be modified here".into());
    }
    Ok(canonical)
}

/// Enables or disables a user LaunchAgent using `launchctl`.
pub fn set_startup_enabled(
    env: &Env,
    policy: &PathPolicy,
    runner: &dyn CommandRunner,
    path: &Path,
    enable: bool,
) -> Result<StepResult, String> {
    let canonical = validate_user_agent_plist(env, policy, path)?;
    let fallback = canonical
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let parsed = parse_plist(&canonical, fallback);
    let domain = format!("gui/{}", current_uid());
    let service = format!("{domain}/{}", parsed.label);
    let path_str = canonical.to_string_lossy().into_owned();

    if enable {
        let _ = runner.run("/bin/launchctl", &["enable", &service]);
        let out = runner
            .run("/bin/launchctl", &["bootstrap", &domain, &path_str])
            .map_err(|e| format!("Could not run launchctl: {e}"))?;
        let ok = out.success() || out.stderr.contains("already loaded") || out.stderr.contains("already bootstrapped");
        Ok(StepResult {
            name: format!("Enable {}", parsed.label),
            ok,
            detail: if ok {
                "Loaded into your user session".into()
            } else {
                out.stderr.trim().to_string()
            },
        })
    } else {
        let _ = runner.run("/bin/launchctl", &["bootout", &domain, &path_str]);
        let out = runner
            .run("/bin/launchctl", &["disable", &service])
            .map_err(|e| format!("Could not run launchctl: {e}"))?;
        let ok = out.success();
        Ok(StepResult {
            name: format!("Disable {}", parsed.label),
            ok,
            detail: if ok {
                "Unloaded and disabled".into()
            } else {
                out.stderr.trim().to_string()
            },
        })
    }
}

/// Unloads and moves a user LaunchAgent `.plist` to the Trash (recorded in UndoLog).
pub fn remove_startup_item(
    env: &Env,
    policy: &PathPolicy,
    runner: &dyn CommandRunner,
    trasher: &dyn Trasher,
    path: &Path,
) -> Result<RemovalReport, String> {
    let canonical = validate_user_agent_plist(env, policy, path)?;
    let domain = format!("gui/{}", current_uid());
    let path_str = canonical.to_string_lossy().into_owned();
    let _ = runner.run("/bin/launchctl", &["bootout", &domain, &path_str]);

    let size = fs::symlink_metadata(&canonical).map(|m| m.len()).unwrap_or(0);
    let plan = RemovalPlan {
        items: vec![PlanItem {
            path: canonical,
            size,
        }],
        total_size: size,
    };
    let remover = Remover::new(env, policy, trasher, UndoLog::for_env(env));
    Ok(remover.execute(&plan, RemovalMode::Trash, &mut |_| {}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::system::CommandOutput;
    use crate::testing::{FakeTrash, Fixture, RecordingRunner};

    fn write_agent(dir: &Path, file: &str, label: &str, program: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let path = dir.join(file);
        let xml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>{label}</string>
  <key>Program</key><string>{program}</string>
  <key>RunAtLoad</key><true/>
</dict></plist>"#
        );
        fs::write(&path, xml).unwrap();
        path
    }

    #[test]
    fn scans_agents_detects_orphans_and_skips_apple() {
        let fx = Fixture::new();
        let agents = fx.lib("LaunchAgents");
        write_agent(&agents, "com.apple.ignore.plist", "com.apple.ignore", "/usr/bin/true");
        write_agent(
            &agents,
            "com.ghost.agent.plist",
            "com.ghost.agent",
            "/nonexistent/ghost-bin",
        );
        let sys_daemons = fx.sys("Library/LaunchDaemons");
        write_agent(
            &sys_daemons,
            "com.vendor.daemon.plist",
            "com.vendor.daemon",
            "/bin/sh",
        );

        let runner = RecordingRunner::new();
        runner.respond(
            "/bin/launchctl",
            CommandOutput {
                status: 0,
                stdout: "PID\tStatus\tLabel\n1234\t0\tcom.vendor.daemon\n".into(),
                stderr: String::new(),
            },
        );

        let scan = scan_startup_items(&fx.env, &runner, &[]);
        assert_eq!(scan.items.len(), 2);
        assert_eq!(scan.orphan_count, 1);
        assert_eq!(scan.running_count, 1);
        assert_eq!(scan.items[0].label, "com.ghost.agent");
        assert!(scan.items[0].is_orphan && scan.items[0].can_toggle && scan.items[0].can_remove);
        assert_eq!(scan.items[1].label, "com.vendor.daemon");
        assert!(scan.items[1].loaded && scan.items[1].pid == Some(1234));
        assert!(!scan.items[1].can_toggle && !scan.items[1].can_remove);
    }

    #[test]
    fn toggles_and_removes_user_agent() {
        let fx = Fixture::new();
        let agents = fx.lib("LaunchAgents");
        let plist = write_agent(&agents, "com.demo.agent.plist", "com.demo.agent", "/bin/sh");
        let policy = PathPolicy::new(&fx.env, &[]);
        let runner = RecordingRunner::new();
        let trash = FakeTrash::new(fx.tmp.path().join("Trash"));

        let step = set_startup_enabled(&fx.env, &policy, &runner, &plist, false).unwrap();
        assert!(step.ok);
        let report = remove_startup_item(&fx.env, &policy, &runner, &trash, &plist).unwrap();
        assert_eq!(report.removed.len(), 1);
        assert!(!plist.exists());
    }
}
