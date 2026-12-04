// Background & Startup Items view: inspect LaunchAgents/LaunchDaemons, toggle or remove user agents.

import { $, h, clear, showError, announce } from './dom.js';
import { invoke, confirm } from './api.js';
import { STARTUP_SCOPE_LABEL, compactPath, plural } from './format.js';
import { state } from './state.js';

const st = state.startup;

const FILTERS = [
  ['all', 'All'],
  ['orphan', 'Orphaned'],
  ['running', 'Running'],
  ['user_agent', 'User Agents'],
  ['system', 'System'],
];

export async function loadStartup() {
  const token = ++st.token;
  st.loading = true;
  render();
  try {
    const scan = await invoke('scan_startup_items');
    if (token !== st.token) return null;
    st.scan = scan;
    announce(`Found ${plural(scan.items.length, 'background item')}, ${scan.orphan_count} orphaned.`);
    document.dispatchEvent(new CustomEvent('pills-changed'));
    return scan;
  } catch (e) {
    if (token !== st.token) return null;
    showError(String(e));
    return null;
  } finally {
    if (token === st.token) {
      st.loading = false;
      render();
    }
  }
}

function visibleItems() {
  if (!st.scan) return [];
  return st.scan.items.filter((item) => {
    if (st.filter === 'orphan') return item.is_orphan;
    if (st.filter === 'running') return item.loaded;
    if (st.filter === 'user_agent') return item.scope === 'user_agent';
    if (st.filter === 'system') return item.scope !== 'user_agent';
    return true;
  });
}

async function toggleAgent(item) {
  const enable = !item.loaded;
  st.busyPath = item.path;
  render();
  try {
    const step = await invoke('set_startup_enabled', { path: item.path, enable });
    if (!step.ok) showError(step.detail || `${step.name} failed`);
    else announce(`${item.label} ${enable ? 'enabled' : 'disabled'}.`);
  } catch (e) {
    showError(String(e));
  } finally {
    st.busyPath = null;
    await loadStartup();
  }
}

async function removeAgent(item) {
  const ok = await confirm(
    `Unload and move ${compactPath(item.path)} to the Trash? You can restore it from History.`,
    { title: `Remove ${item.label}?`, okLabel: 'Move to Trash' },
  );
  if (!ok) return;
  st.busyPath = item.path;
  render();
  try {
    const report = await invoke('remove_startup_item', { path: item.path });
    if (report.failed.length) {
      showError(report.failed.map(([p, w]) => `${p}: ${w}`).join('; '));
    } else {
      announce(`${item.label} moved to Trash.`);
    }
  } catch (e) {
    showError(String(e));
  } finally {
    st.busyPath = null;
    await loadStartup();
  }
}

async function reveal(path) {
  try {
    await invoke('reveal_in_finder', { path });
  } catch (e) {
    showError(String(e));
  }
}

function itemRow(item) {
  const busy = st.busyPath === item.path;
  const dotClass = item.is_orphan ? 'status-dot orphan' : item.loaded ? 'status-dot running' : 'status-dot';
  const dotTitle = item.is_orphan
    ? 'Executable not found on disk'
    : item.loaded
      ? item.pid != null
        ? `Running (PID ${item.pid})`
        : 'Loaded in launchd'
      : 'Not loaded';

  return h(
    'li',
    { class: 'startup-row' },
    h('span', { class: dotClass, title: dotTitle, 'aria-label': dotTitle }),
    h(
      'div',
      {},
      h('div', { class: 'name' }, item.label),
      item.program && h('div', { class: 'path', title: item.program }, compactPath(item.program)),
      h(
        'div',
        { class: 'startup-meta' },
        h('span', { class: 'badge' }, STARTUP_SCOPE_LABEL[item.scope] ?? item.scope),
        item.app_name && h('span', { class: 'badge accent' }, item.app_name),
        item.loaded && h('span', { class: 'badge conf-high' }, item.pid != null ? `PID ${item.pid}` : 'Loaded'),
        item.is_orphan && h('span', { class: 'badge conf-medium' }, 'Orphaned · binary missing'),
        item.run_at_load && h('span', { class: 'badge' }, 'Run at login'),
        item.keep_alive && h('span', { class: 'badge' }, 'Keep alive'),
      ),
    ),
    item.can_toggle
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn compact',
            disabled: busy,
            onclick: () => toggleAgent(item),
          },
          item.loaded ? 'Disable' : 'Enable',
        )
      : h('span', { class: 'badge readonly', title: 'System-wide LaunchAgents/Daemons require root and are view-only here' }, '🔒 System'),
    item.can_remove
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn compact',
            disabled: busy,
            onclick: () => removeAgent(item),
          },
          'Trash',
        )
      : h('span'),
    h(
      'button',
      {
        type: 'button',
        class: 'btn link',
        onclick: () => reveal(item.path),
      },
      'Show in Finder',
    ),
  );
}

export function render() {
  const view = $('#view-startup');
  const items = visibleItems();
  clear(view);

  const filterBar = st.scan
    ? h(
        'div',
        { class: 'sub-toolbar' },
        h(
          'div',
          { class: 'chips', role: 'group', 'aria-label': 'Filter background items' },
          FILTERS.map(([id, label]) => {
            const count = st.scan.items.filter((i) => {
              if (id === 'orphan') return i.is_orphan;
              if (id === 'running') return i.loaded;
              if (id === 'user_agent') return i.scope === 'user_agent';
              if (id === 'system') return i.scope !== 'user_agent';
              return true;
            }).length;
            return h(
              'button',
              {
                type: 'button',
                class: 'chip',
                'aria-pressed': String(st.filter === id),
                onclick: () => {
                  st.filter = id;
                  render();
                },
              },
              `${label} (${count})`,
            );
          }),
        ),
      )
    : null;

  let content;
  if (st.loading && !st.scan) {
    content = h(
      'div',
      { class: 'detail-empty' },
      h('progress', { 'aria-label': 'Scanning background items' }),
      h('p', {}, 'Inspecting LaunchAgents & LaunchDaemons…'),
    );
  } else if (!st.scan) {
    content = h(
      'div',
      { class: 'detail-empty' },
      h('p', {}, 'Inspect third-party background agents & daemons that start with macOS and spot orphaned entries left by deleted apps.'),
      h('button', { type: 'button', class: 'btn primary', onclick: loadStartup }, 'Scan Background Items'),
    );
  } else if (items.length === 0) {
    content = h('p', { class: 'detail-empty' }, 'No background items match this filter.');
  } else {
    content = h('ul', { class: 'clean-list', 'aria-label': 'Background items' }, items.map(itemRow));
  }

  view.append(
    h(
      'div',
      { class: 'cleaner' },
      h(
        'div',
        { class: 'cleaner-head' },
        h('h2', {}, 'Background Items'),
        st.scan &&
          h(
            'span',
            { class: 'dim' },
            `${plural(st.scan.items.length, 'item')} · ${st.scan.running_count} loaded · ${st.scan.orphan_count} orphaned`,
          ),
        h(
          'button',
          { type: 'button', class: 'btn', disabled: st.loading, onclick: loadStartup },
          st.scan ? 'Refresh' : 'Scan',
        ),
      ),
      h(
        'p',
        { class: 'dim view-note' },
        'Third-party LaunchAgents & LaunchDaemons (Apple system services are hidden). User agents can be disabled or moved to Trash.',
      ),
      filterBar,
      h('div', { class: 'detail-scroll' }, content),
    ),
  );
}
