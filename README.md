<div align="center">

<img src="crates/sweeper-app/icons/128x128@2x.png" width="88" alt="Sweeper Kit icon" />

# Sweeper Kit

**A free, open-source, 100% offline macOS cleaner & app uninstaller — built with Rust + Tauri.**

Smart Scan, full app uninstaller with **Reset App** & batch uninstall, cache & dev-junk cleaner, leftover finder, **Large & Old Files**, **Space Lens**, **Background Items**, and reversible **History & Restore** — with a dry run before anything is ever touched.

[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](LICENSE)
![macOS 14+](https://img.shields.io/badge/macOS-14%2B-007aff?style=flat-square)
![100% Offline](https://img.shields.io/badge/network-100%25%20offline-7c3aed?style=flat-square)
![Rust + Tauri](https://img.shields.io/badge/built%20with-Rust%20%2B%20Tauri-dea584?style=flat-square)

</div>

![Sweeper Kit demo: Smart Scan, Uninstaller with real app icons and Reset App, Space Lens, Large & Old Files, Background Items, and History](docs/demo.gif)

<sub>Interactive UI demo recorded from the real interface with fictional sample data via [`docs/demo/`](docs/demo/). Try it in any browser by serving the repo root (`python3 -m http.server`) and opening `/docs/demo/`. To re-record (needs Chrome and `ffmpeg`): `node --experimental-websocket docs/demo/record.mjs`.</sub>

---

## Highlights

| Module | What it does |
| --- | --- |
| **Smart Scan** (`⌘K`) | One-click scan across System & Dev Junk, App Leftovers, Large & Old Files, and Background Items, with live disk usage and safe 1-click cleanup (still dry-run confirmed). |
| **Uninstaller & Reset App** (`⌘F`) | Real macOS app icons, filter chips (`Unused`, `Homebrew`, `App Store`, `Hide Apple`), **Reset App** (clears data/caches while keeping `.app`), multi-select **Batch Uninstall**, Homebrew `--cask --zap`, installer receipts, and drag-and-drop. |
| **Cache & Junk Cleaner** (`⌘R`) | App, browser, and modern developer/IDE caches (Xcode, Simulators, npm, Yarn, pnpm, Bun, Cargo, pip, uv, Poetry, Gradle, CocoaPods, Go, VS Code, Cursor, JetBrains, Homebrew, Docker), Trash, and old downloads. |
| **Leftover Finder** (`⌘L`) | Finds orphaned data in `~/Library` that no installed app claims, ranked by confidence (High / Medium / Low). |
| **Large & Old Files** | Scans your home folder for oversized files (`≥ 20 / 50 / 100 / 500 MB`) filtered by type (Installers `.dmg`/`.pkg`, Archives, Videos, Images, Documents, Audio) and age. Always moves to Trash. |
| **Space Lens** | Visual proportional size breakdown of your home folder with breadcrumb drill-down so you can spot what eats disk space at a glance. |
| **Background Items** | Lists third-party `LaunchAgents` and `LaunchDaemons`, flags orphaned agents whose binary is missing, and lets you enable, disable, or trash user agents. |
| **History & Restore** | Every item moved to Trash or root staging is logged by batch and can be restored to its original path with one click. |

## What it does not do

- **Zero network code:** no telemetry, no analytics, no accounts, no license nags, no update pings. The webview is locked down with `default-src 'self'`.
- **Never touches Apple apps or private data:** Apple bundles (`com.apple.*`), Keychains, Mail, Messages, Photos Library, SSH/GPG/AWS credentials, and personal browser data (history, cookies, passwords, bookmarks) are hard-refused by policy.
- **No blind deletion:** nothing is removed until you confirm a dry-run sheet listing exact paths and sizes. Trash is always the default (and mandatory for Cleaner, Large & Old Files, and Space Lens).

---

## Smart Scan

Press **Scan Mac** (`⌘K`) to run Cleaner, Leftovers, Large & Old Files, and Background Items in parallel. Results populate each section directly so you can either clean safe cache items in one step (via the dry-run confirmation sheet) or jump straight into any module to review details. A live **Macintosh HD** disk meter stays pinned at the bottom of the sidebar and updates after every removal.

## App Uninstaller & Reset App

- Lists apps in `/Applications`, `/Applications/Utilities`, `~/Applications`, and any custom folders you add in Settings, complete with **real macOS app icons** extracted natively via `NSWorkspace`, version, bundle ID, size, last-used date, and install source (App Store, Homebrew, or Other).
- **Filter chips & multi-select:** narrow the list to `Unused` (>180 days or never opened), `Homebrew`, `App Store`, or `Hide Apple`, and click **Select** to uninstall multiple apps in a single batch workflow.
- **4 selection presets:**
  - **Reset app** — keeps the `.app` bundle installed and removes only its support data, caches, preferences, and logs to restore a broken app to a clean state.
  - **App only** — removes just the `.app` bundle.
  - **App + caches** — removes the `.app` and its caches.
  - **Everything** — removes the `.app` and all matched leftovers (Application Support, Containers, Preferences, Caches, Cookies/State, Logs, LaunchAgents, and system `/Library` items).
- Quits running apps politely first (offering Force Quit only if the app refuses after 5 seconds), unloads LaunchAgents/Daemons, clears `defaults` cache, unregisters from Launch Services, and rescans to verify 0 items remain.
- For Homebrew casks, displays the exact `brew uninstall --cask --zap <cask>` command and can execute it after confirmation.
- Supports dropping any `.app` bundle onto the window or the Dock icon.

## Cache & Junk Cleaner

The **Cleaner** section (`⌘R`) lists regenerable files and safe developer caches. Only safe caches are pre-selected, and every run previews a dry-run plan first:

| Category | What it lists |
| --- | --- |
| App caches | Each folder in `~/Library/Caches` (browser, Homebrew, and tool caches have dedicated entries) |
| Logs | App logs in `~/Library/Logs` and crash reports (Sweeper Kit's own log is excluded) |
| Browser caches | Cache, Code Cache, GPUCache, and Service Worker cache folders of Safari, Chrome, Edge, Brave, Arc, and Firefox |
| Developer | Xcode DerivedData, Previews, Archives & DeviceSupport; Simulator caches; npm, Yarn, pnpm, Bun, Cargo, pip, uv, Poetry, Gradle, CocoaPods & Go caches; VS Code, Cursor & JetBrains IDE caches; Homebrew downloads; plus fixed actions (`simctl delete unavailable`, `brew cleanup -s`, `docker system prune -f`) |
| Trash | Every item in `~/.Trash` (never selected by default; asks for a second confirmation before emptying permanently) |
| Old downloads | Items in `~/Downloads` untouched for N days (default 30, configurable in Settings; never selected by default) |

- **Running-app guard:** if an app (e.g. Chrome, VS Code, Cursor) is running, its cache entries are automatically unchecked with a warning.
- **Only IDs cross the UI boundary:** the UI sends ticked entry IDs; Rust rebuilds the plan from its own scan and enforces the path policy before touching disk.

### Custom cleaner rules

Bundled rules live in [`rules/macos-cleaner.json`](rules/macos-cleaner.json). Add overrides in `~/Library/Application Support/Sweeper Kit/cleaner-rules.json` (merged by `id` at startup; invalid files are safely ignored with a notice):

```json
{
  "version": 1,
  "categories": [
    {
      "id": "developer",
      "title": "Developer",
      "items": [
        {
          "id": "mise",
          "title": "mise cache",
          "paths": ["~/Library/Caches/mise"],
          "default_checked": true
        }
      ]
    }
  ]
}
```

## Leftover Finder

The **Leftovers** section (`⌘L`) scans `~/Library` for files no installed or running app claims, grouped and ranked by confidence:

| Confidence | Badge | Meaning | Pre-selected |
| --- | --- | --- | --- |
| High | Removed app (green) | Uninstalled earlier with Sweeper Kit (`removed-apps.json`) | Yes |
| Medium | Unclaimed bundle ID (amber) | Reverse-DNS identifier (`com.vendor.app`) unused by any installed or running app | No |
| Low | Name match only (grey) | Plain folder name in Application Support or Caches with no matching app | No |

Custom orphan rules go in `~/Library/Application Support/Sweeper Kit/orphan-rules.json` (merged with [`rules/macos-orphans.json`](rules/macos-orphans.json)).

## Large & Old Files & Space Lens

- **Large & Old Files** walks your home folder (skipping `~/Library`, `~/.Trash`, dot-folders, and `.app`/Photos bundles) to surface oversized installers (`.dmg`, `.pkg`, `.xip`, `.iso`), archives, videos, images, documents, and audio above `20 / 50 / 100 / 500 MB`.
- **Space Lens** computes immediate child sizes in parallel with `rayon` and renders proportional size bars with breadcrumb drill-down from `Home (~)`.
- Both views use a dedicated **`UserFilePolicy`** that blocks top-level macOS folders (`~/Documents`, `~/Desktop`, `~/Downloads`, etc.), `~/Library`, `~/.Trash`, `.ssh`/`.gnupg`/`.aws`, Photos Libraries, and symlink escapes — and **always moves selected files to the Trash** with an `UndoLog` batch so you can restore anything from **History**.

## Background Items

The **Background Items** view inspects third-party `.plist` services in `~/Library/LaunchAgents`, `/Library/LaunchAgents`, and `/Library/LaunchDaemons` (Apple's `com.apple.*` services are hidden):

- Matches each agent against `launchctl list` to display live **Loaded / PID** status and maps labels/executables to installed apps.
- Flags **Orphaned** entries whose executable no longer exists on disk.
- Lets you **Enable / Disable** (`launchctl bootstrap/bootout/enable/disable`) or **Trash** user-owned `LaunchAgents` safely (system-wide daemons/agents are displayed view-only with `Show in Finder`).

## History & Restore

**History** lists every removal batch (from Uninstaller, Cleaner, Leftovers, Large & Old Files, Space Lens, and Background Items), newest first, with live **In Trash** / **In staging folder** status. Select any restorable items and click **Restore…** to move them back without ever overwriting existing files.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘K` | Jump to **Smart Scan** and start scanning |
| `⌘F` | Jump to **Uninstaller** and focus app search |
| `⌘R` | Jump to **Cleaner** and start scanning |
| `⌘L` | Jump to **Leftovers** and start scanning |
| `⌘1` – `⌘9` | Switch directly between sidebar views |

---

## Administrator scope & Installer receipts

- Machine-wide leftovers (`/Library/LaunchDaemons`, `/Library/LaunchAgents`, `/Library/Application Support`, `/Library/PrivilegedHelperTools`, etc.) and root-owned app bundles are marked **Needs administrator password**.
- **One prompt per operation:** the bundled `sweeper-helper` sidecar runs once via `osascript … with administrator privileges`, validates a strict `SystemPolicy`, unloads daemons (`launchctl bootout`), forgets opted-in `.pkg` receipts (`pkgutil --forget`), and **stages** items in `/Library/Application Support/Sweeper Kit/Staging/<batch>/` instead of deleting them so they remain restorable from **History**.

## Safety model

- **Dry run first:** nothing moves until you confirm exact paths and sizes.
- **Trash by default + Undo log:** recorded in `~/Library/Application Support/Sweeper Kit/undo-log.json`; actions (paths only) logged in `~/Library/Logs/Sweeper Kit/sweeper-kit.log`.
- **Two-layer path policy:** `PathPolicy`, `SystemPolicy`, and `UserFilePolicy` validate canonicalized paths at scan time and again right before removal, rejecting Apple data, symlink escapes, credentials, and user-protected items.
- **Minimal privilege & strict CSP:** only `sweeper-helper` ever elevates, with an empty environment and absolute binary paths; the webview cannot access the network.

## Build

Requires Rust (1.80+) and the Tauri CLI (`cargo install tauri-cli --version "^2" --locked`). No npm or bundler needed — `ui/` is static HTML, CSS, and ES modules.

```sh
cargo test --workspace            # core library tests, helper tests & app smoke tests
cd crates/sweeper-app
cargo tauri build --bundles app   # -> target/release/bundle/macos/Sweeper Kit.app
```

For an unsigned local build copied to `/Applications`, clear the quarantine flag once:

```sh
xattr -cr "/Applications/Sweeper Kit.app"
```

### Full Disk Access

macOS restricts parts of `~/Library/Containers` and protected folders unless Full Disk Access is granted. If Sweeper Kit detects it is off, a banner provides a one-click **Open System Settings** shortcut to **Privacy & Security › Full Disk Access**.

## Milestones

| Milestone | Status |
| --- | --- |
| M1: Uninstaller (core library, app, UI, smoke tests) | Done |
| M2: Cache & Junk Cleaner (rules, core, UI, smoke tests) | Done |
| M3: Leftover Finder and History & Restore (core, UI, smoke tests) | Done |
| M4: Administrator scope, installer receipts, bundled privileged helper | Done |
| M5: Smart Scan, real app icons, Reset App, batch uninstall, Large & Old Files, Space Lens, Background Items | Done |

## License

MIT — see [LICENSE](LICENSE).
