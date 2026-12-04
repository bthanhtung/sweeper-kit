// Large & Old Files view: scan home directory for big files, filter by kind/age, move to Trash.

import { $, h, clear, showError, announce } from './dom.js';
import { invoke, listen, CANCELLED } from './api.js';
import {
  FILE_KIND_LABEL, compactPath, formatAge, formatBytes, formatDate, plural,
} from './format.js';
import {
  body, button, close, foot, setBusy, show, stepRow, title,
} from './sheet.js';
import { state } from './state.js';

const lg = state.large;

const THRESHOLDS = [
  [20, '≥ 20 MB'],
  [50, '≥ 50 MB'],
  [100, '≥ 100 MB'],
  [500, '≥ 500 MB'],
];

const KIND_FILTERS = [
  ['all', 'All'],
  ['installer', 'Installers'],
  ['archive', 'Archives'],
  ['video', 'Videos'],
  ['image', 'Images'],
  ['document', 'Documents'],
  ['audio', 'Audio'],
  ['other', 'Other'],
];

function visibleFiles() {
  if (!lg.scan) return [];
  const q = lg.query.trim().toLowerCase();
  const list = lg.scan.files.filter((f) => {
    if (lg.kindFilter !== 'all' && f.kind !== lg.kindFilter) return false;
    if (q && !f.name.toLowerCase().includes(q) && !f.path.toLowerCase().includes(q)) return false;
    return true;
  });
  const by = {
    size: (a, b) => b.size - a.size,
    oldest: (a, b) => (a.modified ?? 0) - (b.modified ?? 0),
    newest: (a, b) => (b.modified ?? 0) - (a.modified ?? 0),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  }[lg.sort];
  return [...list].sort(by);
}

function totals() {
  if (!lg.scan) return { count: 0, size: 0, items: [] };
  const items = lg.scan.files.filter((f) => lg.selected.has(f.path));
  return {
    count: items.length,
    size: items.reduce((s, f) => s + f.size, 0),
    items,
  };
}

export function applyLargeScan(scan) {
  lg.scan = scan;
  lg.selected = new Set();
  lg.lastSummary = null;
}

export async function startLargeScan() {
  if (lg.scanning) return null;
  const token = ++lg.token;
  lg.scanning = true;
  lg.progress = null;
  lg.lastSummary = null;
  render();
  announce('Scanning home folder for large and old files…');
  const unlisten = await listen('scan-progress', (p) => {
    if (p.stage === 'large_files' && token === lg.token && lg.scanning) {
      lg.progress = p;
      const el = $('#large-progress-text');
      if (el) {
        el.textContent = `Scanning ${p.current} · ${plural(p.found_count, 'file')} (${formatBytes(p.found_bytes)})`;
      }
    }
  });
  try {
    const scan = await invoke('scan_large_files', { minSizeMb: lg.minSizeMb });
    if (token !== lg.token) return null;
    applyLargeScan(scan);
    announce(`Found ${plural(scan.files.length, 'large file')}, ${formatBytes(scan.total_size)}.`);
    document.dispatchEvent(new CustomEvent('pills-changed'));
    return scan;
  } catch (e) {
    if (token !== lg.token || String(e) === CANCELLED) return null;
    lg.scan = null;
    showError(String(e));
    return null;
  } finally {
    unlisten();
    if (token === lg.token) {
      lg.scanning = false;
      lg.progress = null;
      render();
    }
  }
}

async function reveal(path) {
  try {
    await invoke('reveal_in_finder', { path });
  } catch (e) {
    showError(String(e));
  }
}

function confirmTrash() {
  const { items, size } = totals();
  if (!items.length) return;
  show(
    body(
      title('Move selected files to Trash?'),
      h(
        'p',
        { class: 'dim' },
        `${plural(items.length, 'file')} · ${formatBytes(size)}. Files are always moved to the Trash (never permanently deleted) and can be restored from History.`,
      ),
      h(
        'ul',
        { class: 'sheet-list', 'aria-label': 'Files to move to Trash' },
        items.map((f) => h('li', {}, `${compactPath(f.path)} — ${formatBytes(f.size)}`)),
      ),
      h('p', {}, h('strong', {}, `Total: ${formatBytes(size)}`)),
    ),
    foot(
      button('Cancel', { onclick: close, autofocus: true }),
      button('Move to Trash', { kind: 'primary', onclick: () => runTrash(items) }),
    ),
  );
}

async function runTrash(items) {
  setBusy(true);
  const bar = h('progress', { max: items.length, value: 0, 'aria-label': 'Moving files to Trash' });
  const label = h('p', { class: 'dim' }, `Moving 0 of ${items.length}…`);
  show(body(title('Moving to Trash'), bar, label), foot());
  const unlisten = await listen('large-files-progress', ({ done, total }) => {
    bar.max = total;
    bar.value = done;
    label.textContent = `Moving ${done} of ${total}…`;
  });
  try {
    const report = await invoke('trash_large_files', { paths: items.map((f) => f.path) });
    setBusy(false);
    const freed = report.removed.reduce((s, r) => s + r.size, 0);
    const removedSet = new Set(report.removed.map((r) => r.original));
    if (lg.scan) {
      lg.scan.files = lg.scan.files.filter((f) => !removedSet.has(f.path));
      lg.scan.total_size = lg.scan.files.reduce((s, f) => s + f.size, 0);
    }
    for (const p of removedSet) lg.selected.delete(p);
    lg.lastSummary = {
      headline: `Freed ${formatBytes(freed)}`,
      detail: `${plural(report.removed.length, 'file')} moved to Trash.`,
    };
    const done = () => {
      close();
      render();
      document.dispatchEvent(new CustomEvent('disk-changed'));
      document.dispatchEvent(new CustomEvent('pills-changed'));
    };
    show(
      body(
        title('Moved to Trash'),
        h('p', {}, `${formatBytes(freed)} freed · ${plural(report.removed.length, 'file')} moved to Trash.`),
        (report.failed.length > 0 || report.warnings.length > 0) &&
          h(
            'ul',
            { class: 'sheet-list' },
            report.failed.map(([p, why]) => stepRow(false, `${compactPath(p)} — ${why}`)),
            report.warnings.map((w) => stepRow(false, w)),
          ),
        h(
          'p',
          { class: 'dim' },
          'You can put any file back from ',
          h(
            'button',
            {
              type: 'button',
              class: 'btn link',
              onclick: () => {
                done();
                document.dispatchEvent(new CustomEvent('show-view', { detail: 'history' }));
              },
            },
            'History',
          ),
          '.',
        ),
      ),
      foot(button('Done', { kind: 'primary', onclick: done, autofocus: true })),
    );
  } catch (e) {
    close();
    showError(String(e));
  } finally {
    unlisten();
  }
}

function fileRow(file) {
  return h(
    'li',
    { class: 'item' },
    h('input', {
      type: 'checkbox',
      class: 'lead',
      checked: lg.selected.has(file.path),
      'aria-label': `${file.name}, ${formatBytes(file.size)}`,
      onchange: (e) => {
        if (e.target.checked) lg.selected.add(file.path);
        else lg.selected.delete(file.path);
        const top = $('#large-scroll')?.scrollTop ?? 0;
        render();
        const sc = $('#large-scroll');
        if (sc) sc.scrollTop = top;
      },
    }),
    h(
      'div',
      {},
      h('div', { class: 'name' }, file.name),
      h('div', { class: 'path', title: file.path }, compactPath(file.path)),
      h(
        'div',
        {},
        h('span', { class: 'badge accent' }, FILE_KIND_LABEL[file.kind] ?? file.kind),
        h('span', { class: 'badge' }, `Modified ${formatAge(file.modified)} · ${formatDate(file.modified)}`),
      ),
    ),
    h('span', { class: 'size' }, formatBytes(file.size)),
    h(
      'button',
      {
        type: 'button',
        class: 'btn link',
        onclick: () => reveal(file.path),
      },
      'Show in Finder',
    ),
  );
}

export function render() {
  const view = $('#view-large');
  const { count, size } = totals();
  const files = visibleFiles();
  clear(view);

  const thresholdSelect = h(
    'select',
    {
      'aria-label': 'Minimum file size',
      disabled: lg.scanning,
      onchange: (e) => {
        lg.minSizeMb = Number(e.target.value);
        if (lg.scan) startLargeScan();
        else render();
      },
    },
    THRESHOLDS.map(([mb, label]) =>
      h('option', { value: String(mb), selected: lg.minSizeMb === mb }, label)),
  );

  const subToolbar = lg.scan && !lg.scanning
    ? h(
        'div',
        { class: 'sub-toolbar' },
        h(
          'div',
          { class: 'chips', role: 'group', 'aria-label': 'Filter by file type' },
          KIND_FILTERS.map(([id, label]) => {
            const n = id === 'all'
              ? lg.scan.files.length
              : lg.scan.files.filter((f) => f.kind === id).length;
            if (id !== 'all' && n === 0) return null;
            return h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String(lg.kindFilter === id),
                onclick: () => {
                  lg.kindFilter = id;
                  render();
                },
              },
              `${label} (${n})`,
            );
          }),
        ),
        h('input', {
          type: 'search',
          placeholder: 'Filter files…',
          value: lg.query,
          oninput: (e) => {
            lg.query = e.target.value;
            render();
            const inp = view.querySelector('.sub-toolbar input[type="search"]');
            if (inp) {
              inp.focus();
              inp.setSelectionRange(inp.value.length, inp.value.length);
            }
          },
        }),
        h(
          'select',
          {
            'aria-label': 'Sort files',
            onchange: (e) => {
              lg.sort = e.target.value;
              render();
            },
          },
          [
            ['size', 'Largest first'],
            ['oldest', 'Oldest first'],
            ['newest', 'Newest first'],
            ['name', 'Name'],
          ].map(([val, label]) => h('option', { value: val, selected: lg.sort === val }, label)),
        ),
      )
    : null;

  let content;
  if (lg.scanning) {
    content = h(
      'div',
      { class: 'detail-empty' },
      h('progress', { 'aria-label': 'Scanning large files' }),
      h(
        'p',
        { id: 'large-progress-text' },
        lg.progress
          ? `Scanning ${lg.progress.current} · ${plural(lg.progress.found_count, 'file')} (${formatBytes(lg.progress.found_bytes)})`
          : 'Scanning your home folder…',
      ),
    );
  } else if (!lg.scan) {
    content = h(
      'div',
      { class: 'detail-empty' },
      h('p', {}, 'Find large installers (.dmg, .pkg), archives, videos and old files taking up space in your home folder.'),
      h(
        'button',
        { type: 'button', class: 'btn primary', onclick: startLargeScan },
        `Scan for files ≥ ${lg.minSizeMb} MB`,
      ),
    );
  } else {
    content = [
      lg.lastSummary &&
        h(
          'div',
          { class: 'summary-card' },
          h('div', { class: 'summary-icon', 'aria-hidden': 'true' }, '✓'),
          h(
            'div',
            { class: 'summary-copy' },
            h('strong', {}, lg.lastSummary.headline),
            h('span', {}, lg.lastSummary.detail),
          ),
        ),
      files.length === 0
        ? h('p', { class: 'detail-empty' }, 'No files match this filter.')
        : h('ul', { class: 'clean-list', 'aria-label': 'Large files' }, files.map(fileRow)),
    ];
  }

  view.append(
    h(
      'div',
      { class: 'cleaner' },
      h(
        'div',
        { class: 'cleaner-head' },
        h('h2', {}, 'Large & Old Files'),
        lg.scan && h('span', { class: 'dim' }, `${plural(lg.scan.files.length, 'file')} · ${formatBytes(lg.scan.total_size)}`),
        thresholdSelect,
        h(
          'button',
          { type: 'button', class: 'btn', disabled: lg.scanning, onclick: startLargeScan },
          lg.scan ? 'Scan again' : 'Scan',
        ),
      ),
      h(
        'p',
        { class: 'dim view-note' },
        'Scans your home folder (skipping Library, Trash & app bundles). Items are always moved to the Trash.',
      ),
      subToolbar,
      h('div', { class: 'detail-scroll', id: 'large-scroll' }, content),
      h(
        'div',
        { class: 'actionbar' },
        h(
          'span',
          { class: 'summary' },
          lg.scan ? `${plural(count, 'file')} selected · ${formatBytes(size)}` : '',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn danger',
            disabled: count === 0 || lg.scanning,
            onclick: confirmTrash,
          },
          'Move to Trash…',
        ),
      ),
    ),
  );
}
