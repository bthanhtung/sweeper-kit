// Space Lens view: visual folder size breakdown with drill-down breadcrumbs and safe Trash removal.

import { $, h, clear, showError, announce } from './dom.js';
import { invoke, listen, CANCELLED } from './api.js';
import { compactPath, formatBytes, plural } from './format.js';
import {
  body, button, close, foot, setBusy, show, stepRow, title,
} from './sheet.js';
import { state } from './state.js';

const sp = state.space;

export async function loadSpaceLens(dir = null) {
  const token = ++sp.token;
  sp.loading = true;
  sp.selected.clear();
  render();
  try {
    const scan = await invoke('scan_space_lens', { dir });
    if (token !== sp.token) return;
    sp.scan = scan;
    announce(`Loaded ${compactPath(scan.dir)}: ${formatBytes(scan.total_size)}`);
  } catch (e) {
    if (token !== sp.token || String(e) === CANCELLED) return;
    showError(String(e));
  } finally {
    if (token === sp.token) {
      sp.loading = false;
      render();
    }
  }
}

function totals() {
  if (!sp.scan) return { count: 0, size: 0, items: [] };
  const items = sp.scan.entries.filter((e) => sp.selected.has(e.path) && e.can_trash);
  return {
    count: items.length,
    size: items.reduce((s, e) => s + e.size, 0),
    items,
  };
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
      title('Move selected items to Trash?'),
      h(
        'p',
        { class: 'dim' },
        `${plural(items.length, 'item')} · ${formatBytes(size)}. Everything moves to the Trash and can be restored from History.`,
      ),
      h(
        'ul',
        { class: 'sheet-list', 'aria-label': 'Items to move to Trash' },
        items.map((e) => h('li', {}, `${compactPath(e.path)} — ${formatBytes(e.size)}`)),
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
  const bar = h('progress', { max: items.length, value: 0, 'aria-label': 'Moving items to Trash' });
  const label = h('p', { class: 'dim' }, `Moving 0 of ${items.length}…`);
  show(body(title('Moving to Trash'), bar, label), foot());
  const unlisten = await listen('space-lens-progress', ({ done, total }) => {
    bar.max = total;
    bar.value = done;
    label.textContent = `Moving ${done} of ${total}…`;
  });
  try {
    const report = await invoke('trash_space_entries', { paths: items.map((e) => e.path) });
    setBusy(false);
    const freed = report.removed.reduce((s, r) => s + r.size, 0);
    sp.lastSummary = {
      headline: `Freed ${formatBytes(freed)}`,
      detail: `${plural(report.removed.length, 'item')} moved to Trash.`,
    };
    const currentDir = sp.scan?.dir ?? null;
    const done = () => {
      close();
      document.dispatchEvent(new CustomEvent('disk-changed'));
      loadSpaceLens(currentDir);
    };
    show(
      body(
        title('Moved to Trash'),
        h('p', {}, `${formatBytes(freed)} freed · ${plural(report.removed.length, 'item')} moved to Trash.`),
        (report.failed.length > 0 || report.warnings.length > 0) &&
          h(
            'ul',
            { class: 'sheet-list' },
            report.failed.map(([p, why]) => stepRow(false, `${compactPath(p)} — ${why}`)),
            report.warnings.map((w) => stepRow(false, w)),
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

function breadcrumbsView() {
  if (!sp.scan) return null;
  const { home, dir } = sp.scan;
  const rel = dir === home ? '' : dir.slice(home.length).replace(/^\/+/, '');
  const parts = rel ? rel.split('/') : [];
  const crumbs = [{ label: 'Home (~)', path: home }];
  let acc = home;
  for (const part of parts) {
    acc = `${acc}/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return h(
    'div',
    { class: 'breadcrumbs', role: 'navigation', 'aria-label': 'Folder path' },
    crumbs.flatMap((c, idx) => {
      const isLast = idx === crumbs.length - 1;
      const btn = h(
        'button',
        {
          type: 'button',
          class: isLast ? 'crumb current' : 'crumb',
          onclick: () => !isLast && loadSpaceLens(c.path),
        },
        c.label,
      );
      return idx === 0 ? [btn] : [h('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '›'), btn];
    }),
  );
}

function entryRow(entry, totalSize) {
  const pct = totalSize > 0 ? Math.min(100, (entry.size / totalSize) * 100) : 0;
  const lead = entry.can_trash
    ? h('input', {
        type: 'checkbox',
        checked: sp.selected.has(entry.path),
        'aria-label': `Select ${entry.name}, ${formatBytes(entry.size)}`,
        onchange: (e) => {
          if (e.target.checked) sp.selected.add(entry.path);
          else sp.selected.delete(entry.path);
          const top = $('#space-scroll')?.scrollTop ?? 0;
          render();
          const sc = $('#space-scroll');
          if (sc) sc.scrollTop = top;
        },
      })
    : h('span', { title: 'Protected folder (drill down to inspect contents)', 'aria-hidden': 'true' }, '🔒');

  const glyph = entry.is_dir ? '📁' : '📄';
  const nameEl = entry.is_dir
    ? h(
        'button',
        {
          type: 'button',
          class: 'space-name-btn dir',
          onclick: () => loadSpaceLens(entry.path),
        },
        entry.name,
      )
    : h('span', { class: 'space-name-btn' }, entry.name);

  return h(
    'div',
    { class: 'space-row' },
    h('div', { class: 'space-fill', style: `width: ${pct.toFixed(1)}%`, 'aria-hidden': 'true' }),
    lead,
    h('span', { 'aria-hidden': 'true' }, glyph),
    nameEl,
    h('span', { class: 'space-pct' }, pct >= 0.1 ? `${pct.toFixed(pct >= 10 ? 0 : 1)}%` : '<0.1%'),
    h('span', { class: 'size' }, formatBytes(entry.size)),
    h(
      'button',
      {
        type: 'button',
        class: 'btn link',
        onclick: () => reveal(entry.path),
      },
      'Show in Finder',
    ),
  );
}

export function render() {
  const view = $('#view-space');
  const { count, size } = totals();
  clear(view);

  let content;
  if (sp.loading) {
    content = h(
      'div',
      { class: 'detail-empty' },
      h('progress', { 'aria-label': 'Measuring folder sizes' }),
      h('p', {}, 'Measuring folder sizes…'),
    );
  } else if (!sp.scan) {
    content = h(
      'div',
      { class: 'detail-empty' },
      h('p', {}, 'Visual size breakdown of your home folder. Click any folder to drill down and spot what eats your disk.'),
      h('button', { type: 'button', class: 'btn primary', onclick: () => loadSpaceLens(null) }, 'Inspect Home Folder'),
    );
  } else {
    content = [
      sp.lastSummary &&
        h(
          'div',
          { class: 'summary-card' },
          h('div', { class: 'summary-icon', 'aria-hidden': 'true' }, '✓'),
          h(
            'div',
            { class: 'summary-copy' },
            h('strong', {}, sp.lastSummary.headline),
            h('span', {}, sp.lastSummary.detail),
          ),
        ),
      sp.scan.entries.length === 0
        ? h('p', { class: 'detail-empty' }, 'This folder is empty.')
        : sp.scan.entries.map((e) => entryRow(e, sp.scan.total_size)),
    ];
  }

  view.append(
    h(
      'div',
      { class: 'cleaner' },
      h(
        'div',
        { class: 'cleaner-head' },
        h('h2', {}, 'Space Lens'),
        sp.scan && h('span', { class: 'dim' }, `${plural(sp.scan.entries.length, 'item')} · ${formatBytes(sp.scan.total_size)}`),
        sp.scan?.parent &&
          h(
            'button',
            {
              type: 'button',
              class: 'btn',
              disabled: sp.loading,
              onclick: () => loadSpaceLens(sp.scan.parent),
            },
            '↑ Up',
          ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            disabled: sp.loading,
            onclick: () => loadSpaceLens(sp.scan?.dir ?? null),
          },
          sp.scan ? 'Refresh' : 'Scan',
        ),
      ),
      breadcrumbsView(),
      h('div', { class: 'detail-scroll', id: 'space-scroll' }, content),
      h(
        'div',
        { class: 'actionbar' },
        h(
          'span',
          { class: 'summary' },
          sp.scan ? `${plural(count, 'item')} selected · ${formatBytes(size)}` : '',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn danger',
            disabled: count === 0 || sp.loading,
            onclick: confirmTrash,
          },
          'Move to Trash…',
        ),
      ),
    ),
  );
}
