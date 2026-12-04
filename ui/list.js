// App list column: real icons, search, filter chips, sort, multi-select batch uninstall.

import { $, h, clear, announce } from './dom.js';
import {
  SOURCE_LABEL, formatBytes, formatAge, hueOf, isUnusedApp, plural,
} from './format.js';
import { sizeOf, state } from './state.js';

let onScan = () => {};
let onBatchUninstall = () => {};
/** path -> {row, size, iconBox} for in-place updates. */
const rows = new Map();
let resortTimer;
/** Option highlighted by the keyboard (aria-activedescendant). */
let active = null;

const FILTERS = [
  ['all', 'All'],
  ['unused', 'Unused'],
  ['homebrew', 'Homebrew'],
  ['app_store', 'App Store'],
];

export function initList(scanHandler, batchHandler = () => {}) {
  onScan = scanHandler;
  onBatchUninstall = batchHandler;
  const list = $('#app-list');
  $('#search').addEventListener('input', (e) => {
    state.query = e.target.value.trim().toLowerCase();
    renderList();
  });
  $('#sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderList();
  });
  $('#toggle-multi').addEventListener('click', () => {
    state.multiMode = !state.multiMode;
    if (!state.multiMode) state.multiSelected.clear();
    syncMultiButton();
    renderList();
  });
  list.addEventListener('keydown', onKeyDown);
  list.addEventListener('focus', () => {
    if (!active) setActive(state.selected ?? visible()[0]?.path ?? null);
  });
  renderFilters();
  syncMultiButton();
}

function syncMultiButton() {
  const btn = $('#toggle-multi');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(state.multiMode));
  btn.classList.toggle('active-toggle', state.multiMode);
  btn.textContent = state.multiMode ? 'Done' : 'Select';
}

export function renderFilters() {
  const bar = $('#app-filters');
  if (!bar) return;
  clear(bar);
  for (const [id, label] of FILTERS) {
    bar.append(
      h(
        'button',
        {
          type: 'button',
          class: 'chip',
          'aria-pressed': String(state.filter === id),
          onclick: () => {
            state.filter = id;
            renderFilters();
            renderList();
          },
        },
        label,
      ),
    );
  }
  bar.append(
    h(
      'button',
      {
        type: 'button',
        class: 'chip',
        'aria-pressed': String(state.hideApple),
        onclick: () => {
          state.hideApple = !state.hideApple;
          renderFilters();
          renderList();
        },
      },
      'Hide Apple',
    ),
  );
}

function visible() {
  const q = state.query;
  const apps = state.apps.filter((a) => {
    if (state.hideApple && a.is_apple) return false;
    if (state.filter === 'unused' && !isUnusedApp(a)) return false;
    if (state.filter === 'homebrew' && a.source.kind !== 'homebrew') return false;
    if (state.filter === 'app_store' && a.source.kind !== 'app_store') return false;
    if (q && !a.name.toLowerCase().includes(q) && !a.bundle_id.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });
  const by = {
    name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    size: (a, b) => (sizeOf(b) ?? -1) - (sizeOf(a) ?? -1),
    used: (a, b) => (b.last_opened ?? -1) - (a.last_opened ?? -1),
  }[state.sort];
  return apps.sort(by);
}

export function renderList() {
  const list = $('#app-list');
  const apps = visible();
  clear(list);
  rows.clear();
  const fragment = document.createDocumentFragment();
  for (const app of apps) fragment.append(buildRow(app));
  list.append(fragment);

  const empty = $('#list-empty');
  empty.hidden = apps.length > 0;
  if (!apps.length) {
    empty.textContent = state.apps.length ? 'No apps match your filter.' : 'No apps found.';
  }
  if (active && !rows.has(active)) active = null;
  syncMarks();
  renderBatchBar();
}

function renderBatchBar() {
  const bar = $('#batch-bar');
  if (!bar) return;
  if (!state.multiMode) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  clear(bar);
  const picked = state.apps.filter((a) => state.multiSelected.has(a.path) && !a.is_apple);
  const totalBytes = picked.reduce((sum, a) => sum + (sizeOf(a) ?? 0), 0);
  bar.append(
    h(
      'span',
      { class: 'summary' },
      picked.length
        ? `${plural(picked.length, 'app')} · ${formatBytes(totalBytes)}`
        : 'Tick apps to uninstall together',
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'btn danger compact',
        disabled: picked.length === 0,
        onclick: () => onBatchUninstall(picked.map((a) => a.path)),
      },
      picked.length ? `Uninstall ${picked.length}…` : 'Uninstall…',
    ),
  );
}

function buildRow(app) {
  const size = h('span', { class: 'app-size' }, formatBytes(sizeOf(app)));
  const iconBox = appIcon(app);
  const check = state.multiMode
    ? h('input', {
        type: 'checkbox',
        class: 'app-check',
        checked: state.multiSelected.has(app.path),
        disabled: app.is_apple,
        title: app.is_apple ? 'Apple apps are read-only' : `Select ${app.name}`,
        'aria-label': `Select ${app.name}`,
        onclick: (e) => e.stopPropagation(),
        onchange: (e) => {
          if (e.target.checked) state.multiSelected.add(app.path);
          else state.multiSelected.delete(app.path);
          renderBatchBar();
        },
      })
    : null;

  const row = h(
    'li',
    {
      class: state.multiMode ? 'app-row with-check' : 'app-row',
      role: 'option',
      id: rowId(app.path),
      'aria-selected': 'false',
      'aria-label': `${app.name}, version ${app.version ?? 'unknown'}`,
      onclick: () => {
        if (state.multiMode && !app.is_apple) {
          if (state.multiSelected.has(app.path)) state.multiSelected.delete(app.path);
          else state.multiSelected.add(app.path);
          renderList();
        } else {
          choose(app.path);
        }
      },
    },
    check,
    iconBox,
    h('span', { class: 'app-name' }, app.name),
    size,
    h(
      'span',
      { class: 'app-meta' },
      app.source.kind !== 'other' && h('span', { class: 'badge' }, SOURCE_LABEL[app.source.kind]),
      app.is_apple && h('span', { class: 'badge readonly' }, 'Apple'),
      h(
        'span',
        { class: 'dim ellipsis' },
        [app.version && `v${app.version}`, app.last_opened == null ? 'Never opened' : formatAge(app.last_opened)]
          .filter(Boolean)
          .join(' · '),
      ),
    ),
  );
  rows.set(app.path, { row, size, iconBox });
  return row;
}

export function appIcon(app, large = false) {
  const dataUrl = state.icons.get(app.path);
  const icon = h('span', {
    class: large ? 'app-icon large' : 'app-icon',
    'data-icon-path': app.path,
    'aria-hidden': 'true',
  });
  if (dataUrl) {
    icon.classList.add('has-img');
    icon.append(h('img', { src: dataUrl, alt: '' }));
  } else {
    icon.textContent = [...app.name][0]?.toUpperCase() ?? '?';
    icon.style.setProperty('--hue', hueOf(app.bundle_id));
  }
  return icon;
}

/** Swaps monogram for a real macOS icon PNG in-place when `app-icon` arrives. */
export function updateIcon({ path, data_url: dataUrl }) {
  if (!dataUrl) return;
  state.icons.set(path, dataUrl);
  const entry = rows.get(path);
  if (entry) applyIconImg(entry.iconBox, dataUrl);
  const detailIcon = document.querySelector(`#detail [data-icon-path="${CSS.escape(path)}"]`);
  if (detailIcon) applyIconImg(detailIcon, dataUrl);
}

function applyIconImg(el, dataUrl) {
  el.classList.add('has-img');
  el.textContent = '';
  el.style.removeProperty('--hue');
  el.append(h('img', { src: dataUrl, alt: '' }));
}

/** Stable DOM id for aria-activedescendant (djb2 hash of the path). */
const rowId = (path) => `app-${[...path].reduce((a, c) => (a * 33 + c.codePointAt(0)) >>> 0, 5381)}`;

function syncMarks() {
  for (const [path, { row }] of rows) {
    row.setAttribute('aria-selected', String(path === state.selected));
    row.classList.toggle('active', path === active);
  }
  const list = $('#app-list');
  const entry = rows.get(active);
  if (entry) {
    list.setAttribute('aria-activedescendant', entry.row.id);
    entry.row.scrollIntoView({ block: 'nearest' });
  } else {
    list.removeAttribute('aria-activedescendant');
  }
}

function setActive(path) {
  active = path;
  syncMarks();
}

/** Selects and scans. */
function choose(path) {
  state.selected = path;
  setActive(path);
  onScan(path);
}

/** Highlights `path` in the list without scanning (used for dropped apps). */
export function highlight(path) {
  state.selected = path;
  active = path;
  syncMarks();
}

function onKeyDown(event) {
  const apps = visible();
  if (!apps.length) return;
  const index = apps.findIndex((a) => a.path === active);
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(index + 1, apps.length - 1) : Math.max(index - 1, 0);
    const path = apps[index < 0 ? 0 : next].path;
    state.selected = path;
    setActive(path);
    announce(apps.find((a) => a.path === path).name);
  } else if (event.key === 'Enter' && index >= 0) {
    event.preventDefault();
    choose(active);
  }
}

/** Applies an `app-sizes` event without rebuilding the list. */
export function updateSize({ path, size }) {
  state.sizes.set(path, size);
  const entry = rows.get(path);
  if (entry) entry.size.textContent = formatBytes(size);
  if (state.multiMode && state.multiSelected.has(path)) renderBatchBar();
  if (state.sort === 'size') {
    clearTimeout(resortTimer);
    resortTimer = setTimeout(renderList, 300);
  }
}
