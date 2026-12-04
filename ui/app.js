// Entry point: wires all views, sidebar disk meter & pills, shortcuts and Rust events.

import { $, h, clear, showError, announce } from './dom.js';
import { invoke, listen, CANCELLED } from './api.js';
import { formatBytes } from './format.js';
import { highlight, initList, renderList, updateIcon, updateSize } from './list.js';
import {
  initDetail, refreshDetail, renderDetail, showLoading, showPlaceholder,
} from './detail.js';
import { render as renderSmart, runSmartScan } from './smart_scan.js';
import { render as renderCleaner, startScan } from './cleaner.js';
import { render as renderLeftovers, startScan as startLeftoversScan } from './leftovers.js';
import { render as renderLarge } from './large_files.js';
import { render as renderSpace, loadSpaceLens } from './space_lens.js';
import { render as renderStartup, loadStartup } from './startup.js';
import { render as renderHistory, loadHistory } from './history.js';
import { initSettings, renderSettings } from './settings.js';
import { startBatchUninstall, startBrewZap, startUninstall } from './sheet.js';
import { state } from './state.js';

const VIEWS = ['smart', 'cleaner', 'leftovers', 'large', 'space', 'uninstaller', 'startup', 'history', 'settings'];

async function loadApps() {
  try {
    state.apps = await invoke('list_apps');
    renderList();
    if (!state.scan) showPlaceholder();
    updatePills();
    announce(`${state.apps.length} apps`);
  } catch (e) {
    showError(String(e));
  }
}

async function refreshDisk() {
  try {
    state.disk = await invoke('disk_usage');
  } catch {
    state.disk = null;
  }
  renderDiskWidget();
  if (!$('#view-smart').hidden) renderSmart();
}

function renderDiskWidget() {
  const el = $('#disk-widget');
  if (!el) return;
  const disk = state.disk;
  if (!disk || !disk.total) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const pct = Math.min(100, Math.round((disk.used / disk.total) * 100));
  const tone = pct >= 90 ? 'disk-fill crit' : pct >= 78 ? 'disk-fill warn' : 'disk-fill';
  clear(el);
  el.append(
    h(
      'div',
      { class: 'disk-head' },
      h('strong', {}, 'Macintosh HD'),
      h('span', {}, `${pct}%`),
    ),
    h('div', { class: 'disk-track' }, h('div', { class: tone, style: `width:${pct}%` })),
    h('div', { class: 'disk-sub' }, `${formatBytes(disk.available)} free of ${formatBytes(disk.total)}`),
  );
}

function setPill(id, text) {
  const el = $(`#${id}`);
  if (!el) return;
  el.hidden = !text;
  if (text) el.textContent = text;
}

function updatePills() {
  setPill('pill-apps', state.apps.length ? String(state.apps.length) : '');
  setPill('pill-cleaner', state.clean.scan?.total_size ? formatBytes(state.clean.scan.total_size) : '');
  setPill('pill-leftovers', state.leftovers.scan?.total_size ? formatBytes(state.leftovers.scan.total_size) : '');
  setPill('pill-large', state.large.scan?.total_size ? formatBytes(state.large.scan.total_size) : '');
  setPill('pill-startup', state.startup.scan?.orphan_count ? String(state.startup.scan.orphan_count) : '');
}

/** Scans `path`; a newer request makes older results irrelevant. */
async function scanApp(path) {
  const token = ++state.scanToken;
  const known = state.apps.find((a) => a.path === path);
  showLoading(known ? known.name : path);
  try {
    const scan = await invoke('scan_app', { path });
    if (token !== state.scanToken) return;
    state.scan = scan;
    state.preset = 'Everything';
    state.receipts = [];
    state.forgetReceipts = new Set();
    renderDetail();
    announce(`${scan.app.name}: ${scan.groups.length} groups of leftovers`);
    loadReceipts(scan.app.path, token);
  } catch (e) {
    if (token !== state.scanToken || String(e) === CANCELLED) return;
    state.scan = null;
    showPlaceholder(String(e));
  }
}

async function loadReceipts(path, token) {
  try {
    const receipts = await invoke('receipts', { path });
    if (token !== state.scanToken) return;
    state.receipts = receipts;
    if (receipts.length) refreshDetail();
  } catch {
    // Receipts are optional.
  }
}

/** After an uninstall or reset: refresh app list, disk space and show summary. */
async function afterRemoval(summary) {
  state.scan = null;
  state.selected = null;
  state.multiSelected.clear();
  state.multiMode = false;
  const multiBtn = $('#toggle-multi');
  if (multiBtn) {
    multiBtn.setAttribute('aria-pressed', 'false');
    multiBtn.classList.remove('active-toggle');
    multiBtn.textContent = 'Select';
  }
  state.lastUninstallSummary = summary ?? null;
  state.scanToken += 1;
  showPlaceholder();
  await Promise.all([loadApps(), refreshDisk()]);
  refreshFda();
}

async function refreshFda() {
  const banner = $('#fda-banner');
  let status = 'Unknown';
  try {
    status = await invoke('fda_status');
  } catch {
    // Unknown means no banner.
  }
  banner.hidden = status !== 'Denied';
  if (status !== 'Denied') return;
  clear(banner);
  banner.append(
    h('strong', {}, 'Full Disk Access is off'),
    h('p', {}, 'Without it some app data (containers, mail, Safari) cannot be found. Turn on Sweeper Kit in Privacy & Security › Full Disk Access, then reopen the app.'),
    h('button', {
      type: 'button',
      class: 'btn compact',
      onclick: () => invoke('open_fda_settings').catch((e) => showError(String(e))),
    }, 'Open System Settings'),
  );
}

/** An app dropped on the window or the Dock icon. */
function openDropped(path) {
  const known = state.apps.find((a) => a.path === path);
  if (known) highlight(path);
  showView('uninstaller');
  scanApp(path);
}

function showView(name) {
  if (!VIEWS.includes(name)) return;
  for (const view of VIEWS) {
    $(`#view-${view}`).hidden = view !== name;
    const nav = $(`#nav-${view}`);
    if (view === name) nav.setAttribute('aria-current', 'page');
    else nav.removeAttribute('aria-current');
  }
  if (name === 'smart') renderSmart();
  if (name === 'cleaner') renderCleaner();
  if (name === 'leftovers') renderLeftovers();
  if (name === 'large') renderLarge();
  if (name === 'space') {
    renderSpace();
    if (!state.space.scan && !state.space.loading) loadSpaceLens(null);
  }
  if (name === 'startup') {
    renderStartup();
    if (!state.startup.scan && !state.startup.loading) loadStartup();
  }
  if (name === 'history') {
    renderHistory();
    loadHistory();
  }
  if (name === 'settings') renderSettings();
}

function bindShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'f') {
      e.preventDefault();
      showView('uninstaller');
      $('#search').focus();
      $('#search').select();
    } else if (key === 'r') {
      e.preventDefault();
      if ($('#sheet').open) return;
      showView('cleaner');
      startScan();
    } else if (key === 'l') {
      e.preventDefault();
      if ($('#sheet').open) return;
      showView('leftovers');
      startLeftoversScan();
    } else if (key === 'k') {
      e.preventDefault();
      if ($('#sheet').open) return;
      showView('smart');
      runSmartScan();
    } else if (key >= '1' && key <= '9') {
      const idx = Number(key) - 1;
      if (VIEWS[idx]) {
        e.preventDefault();
        showView(VIEWS[idx]);
      }
    }
  });
  document.addEventListener('show-view', (e) => showView(e.detail));
  document.addEventListener('disk-changed', () => refreshDisk());
  document.addEventListener('pills-changed', () => updatePills());
}

async function main() {
  for (const nav of document.querySelectorAll('.nav-item')) {
    nav.addEventListener('click', () => showView(nav.dataset.view));
  }
  initList(
    scanApp,
    (paths) => startBatchUninstall(paths, afterRemoval),
  );
  initDetail({
    onUninstall: () => startUninstall(state.scan, afterRemoval),
    onBrewZap: (app) => startBrewZap(app, afterRemoval),
  });
  bindShortcuts();

  await listen('app-sizes', (update) => {
    updateSize(update);
    if (!state.scan) showPlaceholder();
  });
  await listen('app-icon', updateIcon);
  await listen('open-app', openDropped);
  window.addEventListener('focus', () => {
    refreshFda();
    refreshDisk();
  });

  state.adminAvailable = await invoke('admin_available');
  await initSettings(loadApps);
  renderSmart();
  await Promise.all([loadApps(), refreshDisk()]);
  refreshFda();

  const pending = await invoke('take_pending_open');
  if (pending) openDropped(pending);
}

main().catch((e) => showError(String(e)));
