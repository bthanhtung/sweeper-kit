// Uninstall, Reset App & Batch Uninstall flows: quit prompts, dry-run sheet, progress and report.

import { $, h, clear, announce, showError } from './dom.js';
import { invoke, listen, confirm } from './api.js';
import { compactPath, formatBytes, plural } from './format.js';
import { state } from './state.js';

const sheet = $('#sheet');
/** While true the sheet cannot be dismissed (work in progress). */
let busy = false;

/** Marks work in progress: the sheet then ignores Esc. */
export function setBusy(value) {
  busy = value;
}

sheet.addEventListener('cancel', (e) => {
  if (busy) e.preventDefault();
});

export function show(...children) {
  clear(sheet);
  sheet.append(...children);
  if (!sheet.open) sheet.showModal();
}

export function close() {
  busy = false;
  if (sheet.open) sheet.close();
}

export const body = (...children) => h('div', { class: 'sheet-body' }, ...children);
export const foot = (...buttons) => h('div', { class: 'sheet-foot' }, ...buttons);
export const title = (text) => h('h2', { id: 'sheet-title' }, text);

export function button(label, { kind = '', onclick, autofocus = false } = {}) {
  return h('button', { type: 'button', class: `btn ${kind}`.trim(), onclick, autofocus }, label);
}

/** Asks to quit running instances; resolves to false if the user declines. */
async function ensureStopped(scan) {
  const running = await invoke('running_instances', { scan });
  if (!running.length) return true;
  const name = scan.app.name;
  const ok = await confirm(`${name} is running and has to be closed before continuing.`, {
    title: `Quit ${name}?`,
    okLabel: 'Quit',
  });
  if (!ok) return false;
  let outcome = await invoke('quit_apps', { scan, allowForce: false });
  if (!outcome.still_running.length) return true;
  const force = await confirm(
    `${name} did not quit within 5 seconds. Forcing it to quit may lose unsaved work.`,
    { title: 'Force quit?', okLabel: 'Force Quit' },
  );
  if (!force) return false;
  outcome = await invoke('quit_apps', { scan, allowForce: true });
  if (outcome.still_running.length) throw new Error(`${name} could not be stopped.`);
  return true;
}

/** Entry point of the Uninstall / Reset app button. `onDone` runs after the report closes. */
export async function startUninstall(scan, onDone) {
  try {
    if (!(await ensureStopped(scan))) return;
    const plan = await invoke('plan_removal', { scan });
    if (!plan.items.length) return;
    const isReset = !plan.items.some((i) => i.path === scan.app.path);
    confirmSheet(scan, plan, isReset, onDone);
  } catch (e) {
    showError(String(e));
  }
}

/** Receipt ids to forget: only those still listed for the app. */
function receiptsToForget() {
  const known = new Set(state.receipts.map((r) => r.pkg_id));
  return [...state.forgetReceipts].filter((id) => known.has(id));
}

function confirmSheet(scan, plan, isReset, onDone) {
  const permanent = state.settings.delete_immediately;
  const action = permanent
    ? 'Delete permanently'
    : isReset
      ? 'Reset app'
      : 'Move to Trash';
  const adminPaths = new Set(
    [...scan.groups.flatMap((g) => g.items), ...scan.other_copies]
      .filter((i) => i.requires_admin)
      .map((i) => i.path),
  );
  const userItems = plan.items.filter((i) => !adminPaths.has(i.path));
  const adminItems = plan.items.filter((i) => adminPaths.has(i.path));
  const forget = isReset ? [] : receiptsToForget();
  const itemRow = (i) => h('li', {}, `${compactPath(i.path)} — ${formatBytes(i.size)}`);
  show(
    body(
      title(isReset ? `Reset ${scan.app.name}?` : `Uninstall ${scan.app.name}?`),
      h(
        'p',
        { class: 'dim' },
        `${plural(plan.items.length, 'item')} · ${formatBytes(plan.total_size)}. ` +
          (isReset ? `${scan.app.name}.app stays installed. ` : '') +
          (permanent
            ? 'These items will be deleted permanently and cannot be restored.'
            : 'These items will be moved to the Trash and can be restored.') +
          (adminItems.length
            ? ' System items are moved to a protected staging folder instead and can be restored from History.'
            : ''),
      ),
      userItems.length > 0 &&
        h('ul', { class: 'sheet-list', 'aria-label': 'Items to remove' }, userItems.map(itemRow)),
      adminItems.length > 0 && [
        h('h3', { class: 'sheet-section' }, 'Requires administrator password (one prompt)'),
        h('ul', { class: 'sheet-list', 'aria-label': 'Items that need the administrator password' }, adminItems.map(itemRow)),
      ],
      forget.length > 0 && [
        h('h3', { class: 'sheet-section' }, 'Installer receipts to forget (same prompt)'),
        h('ul', { class: 'sheet-list', 'aria-label': 'Receipts to forget' }, forget.map((id) => h('li', {}, id))),
      ],
    ),
    foot(
      button('Cancel', { onclick: close, autofocus: true }),
      button(action, {
        kind: permanent ? 'danger' : 'primary',
        onclick: () => run(scan, plan, isReset, forget, onDone),
      }),
    ),
  );
}

async function run(scan, plan, isReset, forget, onDone) {
  busy = true;
  const bar = h('progress', { max: plan.items.length, value: 0, 'aria-label': 'Uninstall progress' });
  const label = h('p', { class: 'dim' }, `Removing 0 of ${plan.items.length}…`);
  show(body(title(isReset ? `Resetting ${scan.app.name}` : `Uninstalling ${scan.app.name}`), bar, label), foot());
  const unlisten = await listen('uninstall-progress', ({ done, total, path }) => {
    bar.max = total;
    bar.value = done;
    label.textContent = `Removing ${done} of ${total}…`;
    announce(`${done} of ${total}: ${path}`);
  });
  try {
    const report = await invoke('uninstall', { scan, forgetReceipts: forget });
    busy = false;
    reportSheet(scan, report, isReset, onDone);
  } catch (e) {
    close();
    showError(String(e));
  } finally {
    unlisten();
  }
}

export function stepRow(ok, text) {
  return h(
    'li',
    { class: 'step' },
    h('span', { class: ok ? 'ok' : 'bad', 'aria-label': ok ? 'Succeeded' : 'Warning' }, ok ? '✓' : '⚠'),
    h('span', {}, text),
  );
}

function reportSheet(scan, report, isReset, onDone) {
  const { removed, failed, warnings } = report.removal;
  const size = removed.reduce((sum, r) => sum + r.size, 0);
  const trashed = removed.some((r) => r.trash_location);
  const summary = {
    headline: isReset
      ? `${scan.app.name} reset · ${formatBytes(size)} freed`
      : `${scan.app.name} uninstalled · ${formatBytes(size)} freed`,
    detail: `${plural(removed.length, 'item')} ${trashed ? 'moved to Trash' : 'removed'}`,
  };
  const done = () => {
    close();
    onDone(summary);
  };
  announce(`${summary.headline}. ${summary.detail}.`);
  show(
    body(
      title(isReset ? `${scan.app.name} reset` : `${scan.app.name} uninstalled`),
      h('p', {}, `${plural(removed.length, 'item')} removed · ${formatBytes(size)} freed`),
      h(
        'ul',
        { class: 'sheet-list', 'aria-label': 'Steps' },
        report.steps.map((s) => stepRow(s.ok, s.detail ? `${s.name} — ${s.detail}` : s.name)),
        report.admin && stepRow(report.admin.ok, report.admin.detail ? `${report.admin.name} — ${report.admin.detail}` : report.admin.name),
        failed.map(([path, why]) => stepRow(false, `${compactPath(path)} — ${why}`)),
        warnings.map((w) => stepRow(false, w)),
      ),
      !isReset &&
        (report.remaining.length === 0
          ? h('p', {}, '0 items left.')
          : [
              h('p', {}, `${plural(report.remaining.length, 'item')} left:`),
              h(
                'ul',
                { class: 'sheet-list', 'aria-label': 'Items left' },
                report.remaining.map(([path, why]) =>
                  h('li', {}, compactPath(path), h('div', { class: 'why' }, why))),
              ),
            ]),
      trashed &&
        h(
          'p',
          { class: 'dim' },
          'Items are in the Trash, or the protected staging folder for system items. ',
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
            'View in History',
          ),
        ),
    ),
    foot(button('Done', { kind: 'primary', onclick: done, autofocus: true })),
  );
}

/** Multi-app batch uninstall flow: scans each selected app, confirms once, uninstalls sequentially. */
export async function startBatchUninstall(appPaths, onDone) {
  if (!appPaths.length) return;
  busy = true;
  const bar = h('progress', { max: appPaths.length, value: 0, 'aria-label': 'Preparing batch uninstall' });
  const label = h('p', { class: 'dim' }, `Scanning 0 of ${appPaths.length} apps…`);
  show(body(title('Preparing uninstall'), bar, label), foot());

  const planned = [];
  try {
    for (let i = 0; i < appPaths.length; i += 1) {
      label.textContent = `Scanning ${i + 1} of ${appPaths.length}…`;
      const scan = await invoke('scan_app', { path: appPaths[i] });
      if (!state.adminAvailable) {
        for (const g of scan.groups) {
          for (const item of g.items) {
            if (item.requires_admin) item.checked = false;
          }
        }
      }
      const plan = await invoke('plan_removal', { scan });
      if (plan.items.length) planned.push({ scan, plan });
      bar.value = i + 1;
    }
    busy = false;
  } catch (e) {
    close();
    showError(String(e));
    return;
  }

  if (!planned.length) {
    close();
    showError('None of the selected apps have removable items.');
    return;
  }

  const totalItems = planned.reduce((s, p) => s + p.plan.items.length, 0);
  const totalBytes = planned.reduce((s, p) => s + p.plan.total_size, 0);
  const permanent = state.settings.delete_immediately;

  show(
    body(
      title(`Uninstall ${plural(planned.length, 'app')}?`),
      h(
        'p',
        { class: permanent ? 'warn' : 'dim' },
        `${plural(totalItems, 'item')} · ${formatBytes(totalBytes)}. ` +
          (permanent
            ? 'All selected apps and their files will be deleted permanently.'
            : 'All selected apps and their leftovers will be moved to the Trash and can be restored from History.'),
      ),
      h(
        'ul',
        { class: 'sheet-list', 'aria-label': 'Apps to uninstall' },
        planned.map(({ scan, plan }) =>
          h('li', {}, `${scan.app.name} — ${plural(plan.items.length, 'item')} (${formatBytes(plan.total_size)})`)),
      ),
    ),
    foot(
      button('Cancel', { onclick: close, autofocus: true }),
      button(permanent ? `Delete ${planned.length} apps` : `Uninstall ${planned.length} apps`, {
        kind: permanent ? 'danger' : 'primary',
        onclick: () => runBatch(planned, onDone),
      }),
    ),
  );
}

async function runBatch(planned, onDone) {
  busy = true;
  const bar = h('progress', { max: planned.length, value: 0, 'aria-label': 'Batch uninstall progress' });
  const label = h('p', { class: 'dim' }, `Uninstalling 0 of ${planned.length}…`);
  show(body(title(`Uninstalling ${plural(planned.length, 'app')}`), bar, label), foot());

  const rows = [];
  let totalRemoved = 0;
  let totalFreed = 0;
  for (let i = 0; i < planned.length; i += 1) {
    const { scan } = planned[i];
    label.textContent = `Uninstalling ${scan.app.name} (${i + 1} of ${planned.length})…`;
    try {
      if (!(await ensureStopped(scan))) {
        rows.push(stepRow(false, `${scan.app.name} — skipped (still running)`));
        bar.value = i + 1;
        continue;
      }
      const report = await invoke('uninstall', { scan, forgetReceipts: [] });
      const freed = report.removal.removed.reduce((s, r) => s + r.size, 0);
      totalRemoved += report.removal.removed.length;
      totalFreed += freed;
      const ok = report.removal.failed.length === 0;
      rows.push(
        stepRow(
          ok,
          `${scan.app.name} — ${plural(report.removal.removed.length, 'item')} removed (${formatBytes(freed)})`,
        ),
      );
    } catch (e) {
      rows.push(stepRow(false, `${scan.app.name} — ${e}`));
    }
    bar.value = i + 1;
  }

  busy = false;
  const summary = {
    headline: `${plural(planned.length, 'app')} processed · ${formatBytes(totalFreed)} freed`,
    detail: `${plural(totalRemoved, 'item')} moved to Trash`,
  };
  const done = () => {
    close();
    onDone(summary);
  };
  show(
    body(
      title('Batch uninstall finished'),
      h('p', {}, `${formatBytes(totalFreed)} freed · ${plural(totalRemoved, 'item')} removed`),
      h('ul', { class: 'sheet-list', 'aria-label': 'Batch results' }, rows),
    ),
    foot(button('Done', { kind: 'primary', onclick: done, autofocus: true })),
  );
}

/** Runs `brew uninstall --cask --zap` after confirmation. */
export async function startBrewZap(app, onDone) {
  try {
    const command = await invoke('brew_zap_command', { app });
    if (!command) return showError('This app was not installed by a Homebrew cask.');
    const ok = await confirm(`Run “${command.join(' ')}”? Homebrew will remove the app and its files.`, {
      title: `Remove ${app.name} with Homebrew?`,
      okLabel: 'Run',
    });
    if (!ok) return;
    busy = true;
    show(
      body(title(`Removing ${app.name}`), h('progress', { 'aria-label': 'Running Homebrew' }), h('p', { class: 'dim' }, command.join(' '))),
      foot(),
    );
    const step = await invoke('brew_zap', { app });
    busy = false;
    announce(step.ok ? 'Homebrew finished.' : 'Homebrew reported a problem.');
    const summary = step.ok
      ? { headline: `${app.name} removed with Homebrew`, detail: command.join(' ') }
      : null;
    show(
      body(
        title(step.ok ? `${app.name} removed` : 'Homebrew could not remove the app'),
        h('ul', { class: 'sheet-list' }, stepRow(step.ok, step.detail || step.name)),
      ),
      foot(button('Done', { kind: 'primary', autofocus: true, onclick: () => { close(); onDone(summary); } })),
    );
  } catch (e) {
    close();
    showError(String(e));
  }
}
