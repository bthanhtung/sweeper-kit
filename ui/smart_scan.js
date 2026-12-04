// Smart Scan overview: 1-click combined scan across Cleaner, Leftovers, Large Files & Background Items.

import { $, h, clear, announce, showError } from './dom.js';
import { invoke } from './api.js';
import { formatBytes, plural } from './format.js';
import { applyCleanerScan } from './cleaner.js';
import { applyScan as applyLeftoverScan } from './leftovers.js';
import { applyLargeScan } from './large_files.js';
import { startClean } from './clean_sheet.js';
import { state } from './state.js';

const sm = state.smart;

function safeCleanerSelected() {
  if (!state.clean.scan) return { ids: [], bytes: 0 };
  const entries = state.clean.scan.categories
    .flatMap((c) => c.entries)
    .filter((e) => state.clean.selected.has(e.id) && !e.refused && e.mode !== 'delete_only');
  return {
    ids: entries.map((e) => e.id),
    bytes: entries.reduce((s, e) => s + (e.size ?? 0), 0),
  };
}

function highLeftovers() {
  if (!state.leftovers.scan) return { count: 0, bytes: 0 };
  const items = state.leftovers.scan.groups
    .filter((g) => g.confidence === 'high')
    .flatMap((g) => g.items)
    .filter((i) => !i.refused);
  return {
    count: items.length,
    bytes: items.reduce((s, i) => s + i.size, 0),
  };
}

export async function runSmartScan() {
  if (sm.scanning) return;
  sm.scanning = true;
  sm.lastSummary = null;
  sm.steps = { cleaner: 'running', leftovers: 'running', large: 'running', startup: 'running' };
  render();
  announce('Running Smart Scan across caches, leftovers, large files and background items…');

  const tasks = [
    invoke('scan_cleaner')
      .then((scan) => {
        applyCleanerScan(scan);
        sm.steps.cleaner = 'done';
        render();
      })
      .catch(() => {
        sm.steps.cleaner = 'error';
        render();
      }),
    invoke('scan_leftovers')
      .then((scan) => {
        applyLeftoverScan(scan);
        sm.steps.leftovers = 'done';
        render();
      })
      .catch(() => {
        sm.steps.leftovers = 'error';
        render();
      }),
    invoke('scan_large_files', { minSizeMb: state.large.minSizeMb })
      .then((scan) => {
        applyLargeScan(scan);
        sm.steps.large = 'done';
        render();
      })
      .catch(() => {
        sm.steps.large = 'error';
        render();
      }),
    invoke('scan_startup_items')
      .then((scan) => {
        state.startup.scan = scan;
        sm.steps.startup = 'done';
        render();
      })
      .catch(() => {
        sm.steps.startup = 'error';
        render();
      }),
  ];

  await Promise.allSettled(tasks);
  sm.scanning = false;
  sm.ran = true;
  document.dispatchEvent(new CustomEvent('disk-changed'));
  document.dispatchEvent(new CustomEvent('pills-changed'));
  render();
  announce('Smart Scan finished.');
}

function cleanSafeJunk() {
  const { ids } = safeCleanerSelected();
  if (!ids.length) {
    showError('No safe cache items are selected to clean.');
    return;
  }
  startClean(ids, (summary) => {
    state.clean.scan = null;
    state.clean.selected = new Set();
    if (summary && summary.count > 0) {
      sm.lastSummary = {
        headline: `Freed ${formatBytes(summary.freed)}`,
        detail: `${plural(summary.count, 'safe cache item')} moved to Trash.`,
      };
    }
    document.dispatchEvent(new CustomEvent('disk-changed'));
    document.dispatchEvent(new CustomEvent('pills-changed'));
    render();
  });
}

function jump(view) {
  document.dispatchEvent(new CustomEvent('show-view', { detail: view }));
}

function statusPill(step) {
  if (step === 'running') return h('span', { class: 'badge accent' }, 'Scanning…');
  if (step === 'done') return h('span', { class: 'badge conf-high' }, 'Ready');
  if (step === 'error') return h('span', { class: 'badge conf-medium' }, 'Skipped');
  return null;
}

function summaryCard({ title: cardTitle, step, metric, sub, view, actionLabel }) {
  return h(
    'div',
    { class: 'smart-card' },
    h(
      'div',
      { class: 'smart-card-head' },
      h('span', { class: 'smart-card-title' }, cardTitle),
      statusPill(step),
    ),
    h('div', { class: 'smart-card-metric' }, metric),
    h('div', { class: 'smart-card-sub' }, sub),
    h(
      'div',
      { class: 'smart-card-foot' },
      h(
        'button',
        { type: 'button', class: 'btn compact', onclick: () => jump(view) },
        actionLabel,
      ),
    ),
  );
}

export function render() {
  const view = $('#view-smart');
  clear(view);

  const safeClean = safeCleanerSelected();
  const hiLeft = highLeftovers();
  const largeScan = state.large.scan;
  const startupScan = state.startup.scan;
  const disk = state.disk;

  const heroSub = disk
    ? `${formatBytes(disk.available)} available of ${formatBytes(disk.total)} · 100% offline, dry-run before every removal.`
    : 'Scan caches, app leftovers, large files and background items in one pass. Nothing is removed until you confirm.';

  const sparkSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  sparkSvg.setAttribute('viewBox', '0 0 24 24');
  sparkSvg.setAttribute('width', '38');
  sparkSvg.setAttribute('height', '38');
  sparkSvg.setAttribute('fill', 'none');
  sparkSvg.setAttribute('stroke', 'currentColor');
  sparkSvg.setAttribute('stroke-width', '1.8');
  sparkSvg.setAttribute('stroke-linecap', 'round');
  sparkSvg.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M12 2.5 14.5 9.5 21.5 12 14.5 14.5 12 21.5 9.5 14.5 2.5 12 9.5 9.5Z');
  sparkSvg.append(p);

  const cards = h(
    'div',
    { class: 'smart-grid' },
    summaryCard({
      title: 'System & Dev Junk',
      step: sm.steps.cleaner,
      metric: state.clean.scan ? formatBytes(safeClean.bytes) : sm.scanning ? '…' : '—',
      sub: state.clean.scan
        ? `${plural(safeClean.ids.length, 'safe item')} pre-selected (${formatBytes(state.clean.scan.total_size)} total found)`
        : 'App, browser, Xcode, npm, Cargo, VS Code & Cursor caches',
      view: 'cleaner',
      actionLabel: state.clean.scan ? 'Review Junk →' : 'Open Cleaner →',
    }),
    summaryCard({
      title: 'App Leftovers',
      step: sm.steps.leftovers,
      metric: state.leftovers.scan ? formatBytes(state.leftovers.scan.total_size) : sm.scanning ? '…' : '—',
      sub: state.leftovers.scan
        ? `${plural(state.leftovers.scan.groups.length, 'orphan group')} (${plural(hiLeft.count, 'high-confidence item')})`
        : 'Library data left behind by uninstalled apps',
      view: 'leftovers',
      actionLabel: state.leftovers.scan ? 'Review Leftovers →' : 'Open Leftovers →',
    }),
    summaryCard({
      title: 'Large & Old Files',
      step: sm.steps.large,
      metric: largeScan ? formatBytes(largeScan.total_size) : sm.scanning ? '…' : '—',
      sub: largeScan
        ? `${plural(largeScan.files.length, 'file')} ≥ ${state.large.minSizeMb} MB in your home folder`
        : 'Old DMG installers, archives, videos & oversized files',
      view: 'large',
      actionLabel: largeScan ? 'Browse Files →' : 'Open Large Files →',
    }),
    summaryCard({
      title: 'Background Items',
      step: sm.steps.startup,
      metric: startupScan ? `${startupScan.items.length} items` : sm.scanning ? '…' : '—',
      sub: startupScan
        ? `${startupScan.running_count} loaded · ${startupScan.orphan_count} orphaned with missing binary`
        : 'Third-party LaunchAgents & LaunchDaemons',
      view: 'startup',
      actionLabel: startupScan ? 'Manage Items →' : 'Open Background →',
    }),
  );

  const actionBar = sm.ran && !sm.scanning
    ? h(
        'div',
        { class: 'actionbar' },
        h(
          'span',
          { class: 'summary' },
          safeClean.ids.length
            ? `Safe to clean now: ${formatBytes(safeClean.bytes)} (${plural(safeClean.ids.length, 'cache item')})`
            : 'No safe junk items pending. Review individual sections above.',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn primary',
            disabled: safeClean.ids.length === 0,
            onclick: cleanSafeJunk,
          },
          safeClean.ids.length ? `Clean ${formatBytes(safeClean.bytes)}…` : 'Clean Safe Junk…',
        ),
      )
    : null;

  view.append(
    h(
      'div',
      { class: 'cleaner' },
      h(
        'div',
        { class: 'detail-scroll' },
        h(
          'div',
          { class: 'smart-hero' },
          h('div', { class: sm.scanning ? 'smart-ring scanning' : 'smart-ring', 'aria-hidden': 'true' }, sparkSvg),
          h('h2', {}, sm.scanning ? 'Scanning your Mac…' : sm.ran ? 'Smart Scan complete' : 'Smart Scan'),
          h('p', {}, heroSub),
          h(
            'button',
            {
              type: 'button',
              class: 'btn primary smart-cta',
              id: 'smart-scan-btn',
              disabled: sm.scanning,
              onclick: runSmartScan,
            },
            sm.scanning ? 'Scanning…' : sm.ran ? 'Scan Again' : 'Scan Mac',
          ),
        ),
        sm.lastSummary &&
          h(
            'div',
            { class: 'summary-card', style: 'max-width:820px;margin:0 auto 14px;' },
            h('div', { class: 'summary-icon', 'aria-hidden': 'true' }, '✓'),
            h(
              'div',
              { class: 'summary-copy' },
              h('strong', {}, sm.lastSummary.headline),
              h('span', {}, sm.lastSummary.detail),
            ),
            h(
              'button',
              { type: 'button', class: 'btn compact', onclick: () => jump('history') },
              'View History',
            ),
          ),
        cards,
      ),
      actionBar,
    ),
  );
}
