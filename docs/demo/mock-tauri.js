// Demo harness: stands in for the Tauri globals so the real UI runs in a plain
// browser. Fictional sample data only; nothing touches the system. State lives
// in memory and resets on reload. Shapes follow the serde types in
// crates/sweeper-core and crates/sweeper-app.
(() => {
  'use strict';

  const MB = 1_000_000;
  const HOME = '/Users/demo';
  const PIXEL = 'dev.pixelforge.app';

  const ts = (iso) => Math.floor(Date.parse(iso) / 1000);
  const clone = (value) => structuredClone(value);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const sum = (values) => values.reduce((total, v) => total + (v ?? 0), 0);
  const basename = (path) => path.slice(path.lastIndexOf('/') + 1);

  // ---- events ---------------------------------------------------------------

  const listeners = new Map();

  function emit(event, payload) {
    for (const handler of listeners.get(event) ?? []) handler({ event, payload });
  }

  function listen(event, handler) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
    return Promise.resolve(() => listeners.get(event)?.delete(handler));
  }

  // ---- applications -----------------------------------------------------------

  const SIZE = {
    [PIXEL]: 412 * MB,
    'io.notely.mac': 88 * MB,
    'com.tunebox.player': 150 * MB,
    'com.waypoint.navigator': 64 * MB,
    'com.clipstack.app': 21 * MB,
    'com.hexcalc.mac': 9 * MB,
    'app.gridline.desktop': 37 * MB,
    'com.apple.Safari': 486 * MB,
  };

  let apps = [
    app('Pixel Forge', `${HOME}/Applications/Pixel Forge.app`, '4.2.1', PIXEL, '2026-11-05T18:40:00Z', { kind: 'other' }),
    app('Notely', '/Applications/Notely.app', '2.8.0', 'io.notely.mac', '2026-11-06T08:15:00Z', { kind: 'app_store' }),
    app('Tunebox', '/Applications/Tunebox.app', '1.14.3', 'com.tunebox.player', '2026-11-03T21:02:00Z', { kind: 'homebrew', cask: 'tunebox' }),
    app('Waypoint', '/Applications/Waypoint.app', '3.0.2', 'com.waypoint.navigator', '2026-10-30T12:30:00Z', { kind: 'other' }),
    app('Clipstack', '/Applications/Clipstack.app', '1.6.0', 'com.clipstack.app', '2026-11-01T16:45:00Z', { kind: 'other' }),
    app('Hexcalc', '/Applications/Hexcalc.app', '5.1', 'com.hexcalc.mac', '2026-09-18T10:05:00Z', { kind: 'app_store' }),
    app('Gridline', `${HOME}/Applications/Gridline.app`, '0.9.4', 'app.gridline.desktop', null, { kind: 'other' }),
    app('Safari', '/Applications/Safari.app', '18.6', 'com.apple.Safari', '2026-11-06T22:10:00Z', { kind: 'other' }, true),
  ];

  function app(name, path, version, bundleId, lastOpened, source, isApple = false) {
    return {
      path,
      name,
      version,
      bundle_id: bundleId,
      team_id: null,
      size: null,
      last_opened: lastOpened ? ts(lastOpened) : null,
      source,
      is_apple: isApple,
    };
  }

  const findApp = (path) => {
    const found = apps.find((a) => a.path === path);
    if (!found) throw new Error(`demo: no installed app at ${path}`);
    return found;
  };

  // ---- app scans --------------------------------------------------------------

  const item = (path, size, category, reason, extra = {}) => ({
    path,
    size,
    checked: true,
    category,
    reason,
    refused: null,
    shared: false,
    requires_admin: false,
    ...extra,
  });

  function pixelForgeGroups() {
    return [
      { category: 'app_bundle', items: [item(`${HOME}/Applications/Pixel Forge.app`, SIZE[PIXEL], 'app_bundle', 'Application bundle')] },
      { category: 'app_data', items: [item(`${HOME}/Library/Application Support/Pixel Forge`, 180 * MB, 'app_data', 'Named after the app')] },
      { category: 'preferences', items: [item(`${HOME}/Library/Preferences/${PIXEL}.plist`, 24_000, 'preferences', 'Bundle identifier match')] },
      { category: 'caches', items: [item(`${HOME}/Library/Caches/${PIXEL}`, 96 * MB, 'caches', 'Bundle identifier match')] },
      { category: 'cookies_state', items: [item(`${HOME}/Library/Saved Application State/${PIXEL}.savedState`, 1_400_000, 'cookies_state', 'Bundle identifier match')] },
      { category: 'logs', items: [item(`${HOME}/Library/Logs/Pixel Forge`, 6 * MB, 'logs', 'Named after the app')] },
      {
        category: 'background_items',
        items: [
          item(`${HOME}/Library/LaunchAgents/${PIXEL}.updater.plist`, 4_000, 'background_items', 'Launch agent of the app'),
          item(`/Library/PrivilegedHelperTools/${PIXEL}.helper`, 9 * MB, 'background_items', 'Privileged helper installed by the app', { requires_admin: true }),
        ],
      },
    ];
  }

  function genericGroups(a) {
    const size = SIZE[a.bundle_id];
    if (a.is_apple) {
      return [
        {
          category: 'app_bundle',
          items: [item(a.path, size, 'app_bundle', 'Apple app — read only', { checked: false, refused: 'Apple app — read only' })],
        },
      ];
    }
    return [
      { category: 'app_bundle', items: [item(a.path, size, 'app_bundle', 'Application bundle')] },
      { category: 'caches', items: [item(`${HOME}/Library/Caches/${a.bundle_id}`, Math.round(size * 0.2), 'caches', 'Bundle identifier match')] },
      { category: 'preferences', items: [item(`${HOME}/Library/Preferences/${a.bundle_id}.plist`, 16_000, 'preferences', 'Bundle identifier match')] },
    ];
  }

  function scanOf(a) {
    const groups = a.bundle_id === PIXEL ? pixelForgeGroups() : genericGroups(a);
    const otherCopies = a.bundle_id === PIXEL
      ? [item(`${HOME}/Developer/build/Pixel Forge.app`, 402 * MB, 'app_bundle', 'Other copy with the same bundle identifier', { checked: false })]
      : [];
    const everything = [...groups.flatMap((g) => g.items), ...otherCopies];
    return {
      app: { ...clone(a), size: SIZE[a.bundle_id] },
      groups,
      other_copies: otherCopies,
      inaccessible: [],
      total_size: sum(everything.map((i) => i.size)),
    };
  }

  const WANTED = {
    AppOnly: (category) => category === 'app_bundle',
    AppAndCaches: (category) => category === 'app_bundle' || category === 'caches',
    ResetApp: (category) => category !== 'app_bundle',
    Everything: () => true,
  };

  /** Mirrors `apply_preset` in sweeper-core: refused and shared items are never checked. */
  function applyPreset(scan, preset) {
    const wanted = WANTED[preset];
    if (!wanted) throw new Error(`demo: unknown preset ${preset}`);
    const next = clone(scan);
    for (const group of next.groups) {
      for (const i of group.items) i.checked = wanted(group.category) && !i.refused && !i.shared;
    }
    for (const i of next.other_copies) i.checked = false;
    return next;
  }

  const allItems = (scan) => [...scan.groups.flatMap((g) => g.items), ...scan.other_copies];

  function planRemoval(scan) {
    const items = allItems(scan)
      .filter((i) => i.checked && !i.refused)
      .map((i) => ({ path: i.path, size: i.size }));
    return { items, total_size: sum(items.map((i) => i.size)) };
  }

  // ---- running apps, receipts, settings ---------------------------------------

  /** Pixel Forge is running until the first quit request succeeds. */
  let pixelRunning = true;
  const PIXEL_PROCESS = { pid: 4123, path: `${HOME}/Applications/Pixel Forge.app`, name: 'Pixel Forge' };

  const receiptStore = new Map([
    [PIXEL, [{ pkg_id: `${PIXEL}.pkg`, version: '4.2.1', install_location: '/Applications', files_count: 318 }]],
  ]);

  let settings = {
    extra_app_folders: [],
    protected: [],
    delete_immediately: false,
    min_item_size_mb: 0,
    downloads_age_days: 30,
  };

  let removedApps = [
    { bundle_id: 'com.waypoint.maps', name: 'Waypoint', removed_at: ts('2026-10-20T09:00:00Z'), app_path: '/Applications/Waypoint.app' },
  ];

  /** Drops an app from the list after it was removed, and records it in the removed-apps history. */
  function forgetInstalled(a) {
    apps = apps.filter((x) => x.path !== a.path);
    removedApps.push({ bundle_id: a.bundle_id, name: a.name, removed_at: Math.floor(Date.now() / 1000), app_path: a.path });
  }

  // ---- cleaner ----------------------------------------------------------------

  const entry = (id, title, path, size, extra = {}) => ({
    id,
    title,
    path,
    action: null,
    size,
    checked: true,
    warning: null,
    refused: null,
    mode: 'trash',
    ...extra,
  });

  const ACTION_LABEL = {
    simctl_delete_unavailable: 'Delete unavailable simulators',
    brew_cleanup: 'Homebrew cleanup',
    docker_prune: 'Docker prune',
  };

  let cleanCategories = [
    {
      id: 'user-caches',
      title: 'User caches',
      entries: [
        entry('user-caches/pixel-forge', 'Pixel Forge cache', `${HOME}/Library/Caches/${PIXEL}`, 96 * MB),
        entry('user-caches/notely', 'Notely cache', `${HOME}/Library/Caches/io.notely.mac`, 41 * MB),
        entry('user-caches/tunebox', 'Tunebox cache', `${HOME}/Library/Caches/com.tunebox.player`, 18 * MB),
      ],
    },
    {
      id: 'logs',
      title: 'Logs',
      entries: [
        entry('logs/diagnostic-reports', 'Diagnostic reports', `${HOME}/Library/Logs/DiagnosticReports`, 12 * MB),
        entry('logs/clipstack', 'Clipstack logs', `${HOME}/Library/Logs/Clipstack`, 3 * MB),
      ],
    },
    {
      id: 'browser-caches',
      title: 'Browser caches',
      entries: [
        entry('browser-caches/fernfox', 'Fernfox browser cache', `${HOME}/Library/Caches/com.fernfox.browser`, 230 * MB),
      ],
    },
    {
      id: 'developer',
      title: 'Developer',
      entries: [
        entry('developer/derived-data', 'Xcode DerivedData', `${HOME}/Library/Developer/Xcode/DerivedData`, 2_100 * MB),
        entry('developer/npm', 'npm cache', `${HOME}/.npm/_cacache`, 640 * MB),
        entry('developer/brew-cleanup', 'Homebrew old downloads and versions', null, null, { action: 'brew_cleanup' }),
      ],
    },
    {
      id: 'trash',
      title: 'Trash',
      entries: [
        entry('trash/items', 'Trash', `${HOME}/.Trash`, 380 * MB, { checked: false, mode: 'delete_only' }),
      ],
    },
    {
      id: 'old-downloads',
      title: 'Old downloads',
      entries: [
        entry('old-downloads/pixel-forge-installer', 'PixelForge-3.9.dmg', `${HOME}/Downloads/PixelForge-3.9.dmg`, 310 * MB, {
          checked: false,
          warning: 'Older than 30 days',
        }),
        entry('old-downloads/archive-2025', 'archive-2025.zip', `${HOME}/Downloads/archive-2025.zip`, 88 * MB, {
          checked: false,
          warning: 'Older than 30 days',
        }),
      ],
    },
  ];

  const cleanEntries = (selected) => {
    const wanted = new Set(selected);
    return cleanCategories.flatMap((c) => c.entries).filter((e) => wanted.has(e.id) && !e.refused);
  };

  /** Mirrors `CleanPlan::from_scan`: path entries go to Trash or delete lists, actions are deduplicated. */
  function planClean(selected) {
    const plan = { trash_items: [], delete_items: [], actions: [], total_size: 0 };
    for (const e of cleanEntries(selected)) {
      const size = e.size ?? 0;
      if (e.path) (e.mode === 'delete_only' ? plan.delete_items : plan.trash_items).push({ path: e.path, size });
      else if (e.action && !plan.actions.includes(e.action)) plan.actions.push(e.action);
      else continue;
      plan.total_size += size;
    }
    return plan;
  }

  // ---- leftovers --------------------------------------------------------------

  let leftoverGroups = [
    {
      key: 'com.waypoint.maps',
      display_name: 'Waypoint (removed)',
      confidence: 'high',
      items: [
        item(`${HOME}/Library/Application Support/com.waypoint.maps`, 180 * MB, 'app_data', 'Bundle identifier of an app you removed'),
        item(`${HOME}/Library/Caches/com.waypoint.maps`, 50 * MB, 'caches', 'Bundle identifier of an app you removed'),
      ],
    },
    {
      key: 'org.example.legacytool',
      display_name: 'org.example.legacytool',
      confidence: 'medium',
      items: [
        item(`${HOME}/Library/Application Support/org.example.legacytool`, 36 * MB, 'app_data', 'Identifier-shaped name, no installed app uses it', { checked: false }),
      ],
    },
    {
      key: 'Old Sketches',
      display_name: 'Old Sketches',
      confidence: 'low',
      items: [
        item(`${HOME}/Library/Application Support/Old Sketches`, 52 * MB, 'app_data', 'Folder name matches no installed app', { checked: false }),
      ],
    },
  ];

  const leftoverItems = () => leftoverGroups.flatMap((g) => g.items);

  function withGroupSizes(groups) {
    return groups.map((g) => ({ ...g, size: sum(g.items.map((i) => i.size)) }));
  }

  // ---- history ----------------------------------------------------------------

  const historyEntry = (id, batchId, timestamp, original, trashLocation, size, { admin = false, inTrash = true } = {}) => ({
    entry: { id, timestamp, original, trash_location: trashLocation, size, batch_id: batchId, admin },
    in_trash: inTrash,
  });

  const batch = (batchId, timestamp, entries) => ({
    batch_id: batchId,
    timestamp,
    entries,
    size: sum(entries.map((s) => s.entry.size)),
  });

  let batches = [
    batch('batch-0002', ts('2026-11-04T14:20:00Z'), [
      historyEntry('e-0001', 'batch-0002', ts('2026-11-04T14:20:00Z'), `${HOME}/Library/Caches/io.notely.mac-old`, `${HOME}/.Trash/io.notely.mac-old`, 22 * MB),
      historyEntry('e-0002', 'batch-0002', ts('2026-11-04T14:20:00Z'), `${HOME}/Library/Logs/Clipstack`, `${HOME}/.Trash/Clipstack`, 3 * MB, { inTrash: false }),
    ]),
    batch('batch-0001', ts('2026-10-28T10:05:00Z'), [
      historyEntry('e-0003', 'batch-0001', ts('2026-10-28T10:05:00Z'), `${HOME}/Library/Application Support/Hexcalc Legacy`, `${HOME}/.Trash/Hexcalc Legacy`, 14 * MB),
      historyEntry('e-0004', 'batch-0001', ts('2026-10-28T10:05:00Z'), '/Library/LaunchDaemons/com.example.oldsync.plist', '/Library/Application Support/SweeperKit/Staging/com.example.oldsync.plist', 1 * MB, { admin: true }),
    ]),
  ];

  // ---- command handlers -------------------------------------------------------

  /** Fictional macOS squircle SVG icons for the demo apps. */
  const DEMO_ICONS = {
    [PIXEL]: ['#7c3aed', '#ec4899', '<rect x="18" y="18" width="16" height="16" rx="4" fill="#fff" opacity=".95"/><rect x="38" y="18" width="16" height="16" rx="4" fill="#fff" opacity=".6"/><rect x="18" y="38" width="16" height="16" rx="4" fill="#fff" opacity=".6"/><circle cx="46" cy="46" r="8" fill="#fde047"/>'],
    'io.notely.mac': ['#f59e0b', '#f97316', '<rect x="20" y="16" width="32" height="40" rx="5" fill="#fff"/><path d="M27 28h18M27 36h18M27 44h11" stroke="#f59e0b" stroke-width="3.5" stroke-linecap="round"/>'],
    'com.tunebox.player': ['#ec4899', '#e11d48', '<circle cx="31" cy="45" r="7" fill="#fff"/><path d="M38 45V21l14-3v20" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="48" cy="41" r="6" fill="#fff"/>'],
    'com.waypoint.navigator': ['#0ea5e9', '#2563eb', '<circle cx="36" cy="36" r="18" stroke="#fff" stroke-width="3.5" fill="none"/><polygon points="36,21 42,36 36,51 30,36" fill="#fff"/>'],
    'com.clipstack.app': ['#10b981', '#059669', '<rect x="21" y="20" width="30" height="34" rx="5" fill="#fff" opacity=".92"/><rect x="28" y="14" width="16" height="8" rx="3" fill="#d1fae5"/><path d="M28 33h16M28 41h12" stroke="#059669" stroke-width="3.2" stroke-linecap="round"/>'],
    'com.hexcalc.mac': ['#475569', '#1e293b', '<rect x="19" y="19" width="14" height="14" rx="3.5" fill="#fff"/><rect x="39" y="19" width="14" height="14" rx="3.5" fill="#38bdf8"/><rect x="19" y="39" width="14" height="14" rx="3.5" fill="#94a3b8"/><rect x="39" y="39" width="14" height="14" rx="3.5" fill="#f97316"/>'],
    'app.gridline.desktop': ['#6366f1', '#4338ca', '<path d="M20 28h32M20 44h32M28 20v32M44 20v32" stroke="#fff" stroke-width="3.5" stroke-linecap="round" opacity=".92"/>'],
    'com.apple.Safari': ['#38bdf8', '#2563eb', '<circle cx="36" cy="36" r="21" fill="#fff" opacity=".2"/><circle cx="36" cy="36" r="18" stroke="#fff" stroke-width="3" fill="none"/><polygon points="45,27 39,39 27,45 33,33" fill="#ef4444"/><polygon points="27,45 33,33 39,39" fill="#fff"/>'],
  };

  function makeIconDataUrl(bundleId) {
    const spec = DEMO_ICONS[bundleId];
    if (!spec) return null;
    const [c1, c2, shape] = spec;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient></defs><rect x="3" y="3" width="66" height="66" rx="16" fill="url(#g)"/>${shape}</svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  function listApps() {
    const current = apps.slice();
    // Sizes and icons arrive a moment after the list, as they do in the app.
    setTimeout(() => {
      for (const a of current) {
        emit('app-sizes', { path: a.path, size: SIZE[a.bundle_id] });
        const data_url = makeIconDataUrl(a.bundle_id);
        if (data_url) emit('app-icon', { path: a.path, data_url });
      }
    }, 220);
    return apps.map((a) => ({ ...clone(a), size: null }));
  }

  async function uninstall({ scan, forgetReceipts }) {
    const plan = planRemoval(scan);
    const adminPaths = new Set(allItems(scan).filter((i) => i.requires_admin).map((i) => i.path));
    const total = plan.items.length;
    const step = Math.round(1500 / Math.max(total, 1));
    for (const [index, planned] of plan.items.entries()) {
      await sleep(step);
      emit('uninstall-progress', { done: index + 1, total, path: planned.path });
    }

    const removed = plan.items.map((i) => ({
      original: i.path,
      trash_location: adminPaths.has(i.path)
        ? `/Library/Application Support/SweeperKit/Staging/${basename(i.path)}`
        : `${HOME}/.Trash/${basename(i.path)}`,
      size: i.size,
    }));
    const adminCount = plan.items.filter((i) => adminPaths.has(i.path)).length;
    const userCount = plan.items.length - adminCount;
    const forgotten = forgetReceipts ?? [];
    for (const pkgId of forgotten) {
      for (const [bundleId, list] of receiptStore) {
        receiptStore.set(bundleId, list.filter((r) => r.pkg_id !== pkgId));
      }
    }

    const steps = [
      { name: 'Unloaded background items', ok: true, detail: `${PIXEL}.updater` },
      { name: 'Moved app files to the Trash', ok: true, detail: `${userCount} items` },
      ...forgotten.map((pkgId) => ({ name: 'Forgot installer receipt', ok: true, detail: pkgId })),
    ];
    const admin = adminCount > 0
      ? { name: 'Removed system items', ok: true, detail: `${adminCount} items moved to the staging folder` }
      : null;

    // The removal also lands in History, as the real app records it.
    const now = Math.floor(Date.now() / 1000);
    const batchId = `batch-${String(batches.length + 1).padStart(4, '0')}`;
    batches.unshift(batch(batchId, now, removed.map((r, index) => historyEntry(
      `e-${batchId}-${index}`, batchId, now, r.original, r.trash_location, r.size, { admin: adminPaths.has(r.original) },
    ))));

    forgetInstalled(scan.app);
    return { steps, removal: { removed, failed: [], warnings: [] }, admin, remaining: [] };
  }

  async function cleanRun({ selected }) {
    const plan = planClean(selected);
    const steps = [
      ...plan.trash_items.map((i) => ({ kind: 'path', ...i, mode: 'trash' })),
      ...plan.delete_items.map((i) => ({ kind: 'path', ...i, mode: 'delete_only' })),
      ...plan.actions.map((action) => ({ kind: 'action', action })),
    ];
    const pause = Math.round(1200 / Math.max(steps.length, 1));
    const removed = [];
    const actions = [];
    let freed = 0;
    for (const [index, step] of steps.entries()) {
      await sleep(pause);
      if (step.kind === 'path') {
        removed.push({
          original: step.path,
          trash_location: step.mode === 'trash' ? `${HOME}/.Trash/${basename(step.path)}` : null,
          size: step.size,
        });
        freed += step.size;
        emit('clean-progress', { done: index + 1, total: steps.length, path: step.path });
      } else {
        actions.push({ name: ACTION_LABEL[step.action], ok: true, detail: 'Completed' });
        emit('clean-progress', { done: index + 1, total: steps.length, path: ACTION_LABEL[step.action] });
      }
    }
    const done = new Set(cleanEntries(selected).map((e) => e.id));
    cleanCategories = cleanCategories
      .map((c) => ({ ...c, entries: c.entries.filter((e) => !done.has(e.id)) }))
      .filter((c) => c.entries.length > 0);
    return { removed, actions, failed: [], freed, warnings: [] };
  }

  async function removeLeftovers({ selected }) {
    const wanted = new Set(selected);
    const planned = leftoverItems().filter((i) => wanted.has(i.path) && !i.refused);
    const pause = Math.round(900 / Math.max(planned.length, 1));
    for (const [index, i] of planned.entries()) {
      await sleep(pause);
      emit('leftovers-progress', { done: index + 1, total: planned.length, path: i.path });
    }
    const removedPaths = new Set(planned.map((i) => i.path));
    leftoverGroups = leftoverGroups
      .map((g) => ({ ...g, items: g.items.filter((i) => !removedPaths.has(i.path)) }))
      .filter((g) => g.items.length > 0);
    return {
      removed: planned.map((i) => ({
        original: i.path,
        trash_location: `${HOME}/.Trash/${basename(i.path)}`,
        size: i.size,
      })),
      failed: [],
      warnings: [],
    };
  }

  const commands = {
    list_apps: () => listApps(),
    scan_app: async ({ path }) => {
      const found = findApp(path);
      await sleep(600);
      return scanOf(found);
    },
    apply_preset: ({ scan, preset }) => applyPreset(scan, preset),
    plan_removal: ({ scan }) => planRemoval(scan),
    receipts: ({ path }) => {
      const found = apps.find((a) => a.path === path);
      return found ? clone(receiptStore.get(found.bundle_id) ?? []) : [];
    },
    admin_available: () => true,
    fda_status: () => 'Granted',
    open_fda_settings: () => null,
    reveal_in_finder: () => null,
    take_pending_open: () => null,
    rules_warning: () => null,
    clean_rules_warning: () => null,
    orphan_rules_warning: () => null,
    running_instances: ({ scan }) => (scan.app.bundle_id === PIXEL && pixelRunning ? [clone(PIXEL_PROCESS)] : []),
    quit_apps: ({ scan }) => {
      const exited = scan.app.bundle_id === PIXEL && pixelRunning ? [clone(PIXEL_PROCESS)] : [];
      if (exited.length) pixelRunning = false;
      return { exited, forced: [], still_running: [] };
    },
    uninstall: (args) => uninstall(args),
    brew_zap_command: ({ app }) =>
      app.source.kind === 'homebrew' ? ['brew', 'uninstall', '--cask', '--zap', app.source.cask] : null,
    brew_zap: ({ app }) => {
      forgetInstalled(app);
      return { name: 'brew uninstall --cask --zap', ok: true, detail: `${app.name} removed by Homebrew` };
    },
    get_settings: () => clone(settings),
    save_settings: ({ settings: next }) => {
      settings = clone(next);
      return clone(settings);
    },
    scan_cleaner: async () => {
      await sleep(320);
      const categories = cleanCategories.map((c) => ({ ...clone(c), size: sum(c.entries.map((e) => e.size ?? 0)) }));
      return {
        categories,
        inaccessible: [],
        total_size: sum(categories.map((c) => c.size)),
      };
    },
    plan_clean: ({ selected }) => planClean(selected),
    clean: (args) => cleanRun(args),
    scan_leftovers: async () => {
      await sleep(420);
      const groups = withGroupSizes(clone(leftoverGroups));
      return { groups, inaccessible: [], total_size: sum(groups.map((g) => g.size)) };
    },
    plan_leftovers: ({ selected }) => {
      const wanted = new Set(selected);
      const items = leftoverItems()
        .filter((i) => wanted.has(i.path) && !i.refused)
        .map((i) => ({ path: i.path, size: i.size }));
      return { items, total_size: sum(items.map((i) => i.size)) };
    },
    remove_leftovers: (args) => removeLeftovers(args),
    history: () => clone(batches),
    restore: ({ ids }) =>
      ids.map((id) => {
        const status = batches.flatMap((b) => b.entries).find((s) => s.entry.id === id);
        if (!status) return { id, ok: false, path_or_error: 'No longer in history' };
        if (!status.in_trash) return { id, ok: false, path_or_error: 'No longer in Trash' };
        status.in_trash = false;
        return { id, ok: true, path_or_error: status.entry.original };
      }),
    forget_history: ({ ids }) => {
      const wanted = new Set(ids);
      let count = 0;
      batches = batches
        .map((b) => ({
          ...b,
          entries: b.entries.filter((s) => {
            const drop = wanted.has(s.entry.id) && !s.in_trash;
            if (drop) count += 1;
            return !drop;
          }),
        }))
        .filter((b) => b.entries.length > 0);
      return count;
    },
    removed_apps: () => clone(removedApps),
    forget_removed_app: ({ bundleId }) => {
      removedApps = removedApps.filter((a) => a.bundle_id !== bundleId);
      return null;
    },
    disk_usage: () => ({ total: 500_000 * MB, available: 142_000 * MB, used: 358_000 * MB }),
    scan_large_files: async ({ minSizeMb = 50 }) => {
      await sleep(520);
      const files = [
        { path: `${HOME}/Downloads/Xcode_16.xip`, name: 'Xcode_16.xip', size: 3_420 * MB, modified: ts('2026-06-12T09:00:00Z'), accessed: ts('2026-06-12T09:00:00Z'), kind: 'installer' },
        { path: `${HOME}/Movies/ScreenRecording_4K.mov`, name: 'ScreenRecording_4K.mov', size: 1_840 * MB, modified: ts('2026-08-03T14:20:00Z'), accessed: ts('2026-08-03T14:20:00Z'), kind: 'video' },
        { path: `${HOME}/Downloads/PostgreSQL-17.dmg`, name: 'PostgreSQL-17.dmg', size: 390 * MB, modified: ts('2026-05-19T11:10:00Z'), accessed: ts('2026-05-19T11:10:00Z'), kind: 'installer' },
        { path: `${HOME}/Documents/backup-2025.tar.gz`, name: 'backup-2025.tar.gz', size: 610 * MB, modified: ts('2025-12-20T08:00:00Z'), accessed: ts('2025-12-20T08:00:00Z'), kind: 'archive' },
      ].filter((f) => f.size >= minSizeMb * MB);
      return { root: HOME, min_size: minSizeMb * MB, files, total_size: sum(files.map((f) => f.size)), scanned_files: 1240, skipped: [] };
    },
    trash_large_files: ({ paths }) => ({
      removed: paths.map((p) => ({ original: p, size: 390 * MB, trash_location: `${HOME}/.Trash/${basename(p)}` })),
      failed: [],
      warnings: [],
    }),
    scan_space_lens: ({ dir }) => {
      const current = dir ?? HOME;
      const entries = current === HOME
        ? [
            { path: `${HOME}/Movies`, name: 'Movies', size: 18_400 * MB, is_dir: true, can_trash: false, modified: ts('2026-10-01T10:00:00Z') },
            { path: `${HOME}/Downloads`, name: 'Downloads', size: 6_250 * MB, is_dir: true, can_trash: false, modified: ts('2026-11-04T10:00:00Z') },
            { path: `${HOME}/Documents`, name: 'Documents', size: 4_120 * MB, is_dir: true, can_trash: false, modified: ts('2026-11-02T10:00:00Z') },
            { path: `${HOME}/Workspace`, name: 'Workspace', size: 22_800 * MB, is_dir: true, can_trash: true, modified: ts('2026-11-06T10:00:00Z') },
          ]
        : [
            { path: `${current}/Xcode_16.xip`, name: 'Xcode_16.xip', size: 3_420 * MB, is_dir: false, can_trash: true, modified: ts('2026-06-12T09:00:00Z') },
            { path: `${current}/PostgreSQL-17.dmg`, name: 'PostgreSQL-17.dmg', size: 390 * MB, is_dir: false, can_trash: true, modified: ts('2026-05-19T11:10:00Z') },
          ];
      return {
        dir: current,
        home: HOME,
        parent: current === HOME ? null : HOME,
        total_size: sum(entries.map((e) => e.size)),
        entries,
        skipped: [],
      };
    },
    trash_space_entries: ({ paths }) => ({
      removed: paths.map((p) => ({ original: p, size: 390 * MB, trash_location: `${HOME}/.Trash/${basename(p)}` })),
      failed: [],
      warnings: [],
    }),
    scan_startup_items: async () => {
      await sleep(260);
      return {
      items: [
        { id: `${HOME}/Library/LaunchAgents/com.oldapp.updater.plist`, label: 'com.oldapp.updater', path: `${HOME}/Library/LaunchAgents/com.oldapp.updater.plist`, scope: 'user_agent', program: '/Applications/OldApp.app/Contents/MacOS/updater', run_at_load: true, keep_alive: false, disabled: false, loaded: false, pid: null, app_name: null, is_orphan: true, can_toggle: true, can_remove: true },
        { id: `${HOME}/Library/LaunchAgents/${PIXEL}.updater.plist`, label: `${PIXEL}.updater`, path: `${HOME}/Library/LaunchAgents/${PIXEL}.updater.plist`, scope: 'user_agent', program: `${HOME}/Applications/Pixel Forge.app/Contents/MacOS/updater`, run_at_load: true, keep_alive: true, disabled: false, loaded: true, pid: 4125, app_name: 'Pixel Forge', is_orphan: false, can_toggle: true, can_remove: true },
        { id: '/Library/LaunchDaemons/com.docker.vmnetd.plist', label: 'com.docker.vmnetd', path: '/Library/LaunchDaemons/com.docker.vmnetd.plist', scope: 'system_daemon', program: '/Library/PrivilegedHelperTools/com.docker.vmnetd', run_at_load: true, keep_alive: true, disabled: false, loaded: true, pid: 612, app_name: null, is_orphan: false, can_toggle: false, can_remove: false },
      ],
      running_count: 2,
      orphan_count: 1,
    };
    },
    set_startup_enabled: ({ enable }) => ({ name: enable ? 'Enable agent' : 'Disable agent', ok: true, detail: 'Updated' }),
    remove_startup_item: ({ path }) => ({
      removed: [{ original: path, size: 2048, trash_location: `${HOME}/.Trash/${basename(path)}` }],
      failed: [],
      warnings: [],
    }),
  };

  function invoke(command, args = {}) {
    const handler = commands[command];
    if (!handler) {
      console.warn(`demo: unknown command ${command}`);
      return Promise.reject(new Error(`demo: unknown command ${command}`));
    }
    return Promise.resolve().then(() => handler(args));
  }

  window.__TAURI__ = {
    core: { invoke },
    event: { listen },
    dialog: {
      // Every confirmation is accepted; the sheets are the real UI.
      ask: () => sleep(150).then(() => true),
      open: () => Promise.resolve('/Users/demo/Applications'),
    },
  };
})();
