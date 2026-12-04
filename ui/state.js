// Shared UI state. Rust owns the data; this holds what the views display.

export const state = {
  apps: [],
  /** path -> bytes, filled in by `app-sizes` events. */
  sizes: new Map(),
  /** path -> PNG data URL, filled in by `app-icon` events. */
  icons: new Map(),
  /** Volume storage info from `disk_usage`. */
  disk: null,
  query: '',
  sort: 'name',
  /** Uninstaller filter: 'all' | 'unused' | 'homebrew' | 'app_store' | 'other'. */
  filter: 'all',
  hideApple: false,
  /** Multi-select batch uninstall mode in the Uninstaller list. */
  multiMode: false,
  multiSelected: new Set(),
  /** Path of the highlighted app. */
  selected: null,
  /** The app shown in the detail pane (a one-off dropped app is not in `apps`). */
  scan: null,
  preset: 'Everything',
  scanToken: 0,
  /** The privileged helper is bundled, so administrator items can be removed. */
  adminAvailable: false,
  /** Installer receipts of the app in the detail pane. */
  receipts: [],
  /** Receipt package ids the user chose to forget; the server re-checks them. */
  forgetReceipts: new Set(),
  /** Optional summary card shown in Uninstaller after a removal. */
  lastUninstallSummary: null,
  settings: {
    extra_app_folders: [],
    protected: [],
    delete_immediately: false,
    min_item_size_mb: 0,
    downloads_age_days: 30,
  },
  /** Cleaner view: the last scan and what is ticked/expanded. */
  clean: {
    scan: null,
    selected: new Set(),
    expanded: new Set(),
    scanning: false,
    token: 0,
    warning: null,
    lastSummary: null,
  },
  /** Leftovers view: the last scan and what is ticked/expanded. */
  leftovers: {
    scan: null,
    selected: new Set(),
    expanded: new Set(),
    scanning: false,
    token: 0,
    warning: null,
    lastSummary: null,
  },
  /** Large & Old Files view. */
  large: {
    scan: null,
    minSizeMb: 50,
    kindFilter: 'all',
    sort: 'size',
    query: '',
    selected: new Set(),
    scanning: false,
    progress: null,
    token: 0,
    lastSummary: null,
  },
  /** Space Lens folder drill-down view. */
  space: {
    scan: null,
    selected: new Set(),
    loading: false,
    token: 0,
    lastSummary: null,
  },
  /** Background & Startup Items view. */
  startup: {
    scan: null,
    filter: 'all',
    loading: false,
    busyPath: null,
    token: 0,
  },
  /** Smart Scan overview. */
  smart: {
    scanning: false,
    ran: false,
    steps: {
      cleaner: 'idle',
      leftovers: 'idle',
      large: 'idle',
      startup: 'idle',
    },
    lastSummary: null,
  },
  /** History view: Trash batches, newest first. */
  history: {
    batches: [],
    loaded: false,
    selected: new Set(),
    expanded: new Set(),
    token: 0,
  },
};

export const sizeOf = (app) => state.sizes.get(app.path) ?? app.size;
