// Scripted demo timeline. Drives the real UI inside the same-origin iframe of stage.html:
// an eased cursor moves to an element, shows a press, then dispatches a real click().
// Time passes only through setTimeout, so Chrome virtual time (see record.mjs) controls it.
// Exposes window.__demoLength (ms, total virtual length) and window.__demoDone.
(() => {
  'use strict';

  const FRAME = 1000 / 60;
  const frame = document.getElementById('app');
  const win = document.getElementById('window');
  const cursor = document.getElementById('cursor');
  const arrow = cursor.querySelector('svg');
  const ripple = document.getElementById('ripple');

  let elapsed = 0;
  const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const sleep = async (ms) => {
    elapsed += ms;
    await tick(ms);
  };

  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);
  const easeOut = (t) => 1 - (1 - t) ** 3;

  async function animate(ms, step, ease = easeInOut) {
    const steps = Math.max(1, Math.round(ms / FRAME));
    for (let i = 1; i <= steps; i += 1) {
      await sleep(ms / steps);
      step(ease(i / steps));
    }
  }

  const pos = { x: 980, y: 610 };
  const paint = () => {
    cursor.style.transform = `translate(${pos.x - 3}px, ${pos.y - 2}px)`;
  };

  async function moveTo(x, y, ms = 780) {
    const from = { ...pos };
    const dx = x - from.x;
    const dy = y - from.y;
    const dist = Math.hypot(dx, dy) || 1;
    const bend = Math.min(54, dist * 0.11);
    const nx = (-dy / dist) * bend;
    const ny = (dx / dist) * bend;
    const duration = Math.max(300, Math.min(ms, dist * 1.35));
    await animate(duration, (t) => {
      const arc = Math.sin(Math.PI * t);
      pos.x = from.x + dx * t + nx * arc;
      pos.y = from.y + dy * t + ny * arc;
      paint();
    });
  }

  async function pressEffect() {
    arrow.style.transform = 'scale(0.86)';
    ripple.style.transform = `translate(${pos.x}px, ${pos.y}px) scale(0.4)`;
    ripple.style.opacity = '1';
    const x = pos.x;
    const y = pos.y;
    await tick(85);
    arrow.style.transform = 'scale(1)';
    const steps = 16;
    for (let i = 1; i <= steps; i += 1) {
      await tick(20);
      const t = easeOut(i / steps);
      ripple.style.transform = `translate(${x}px, ${y}px) scale(${0.4 + t * 0.9})`;
      ripple.style.opacity = String(1 - t);
    }
    ripple.style.opacity = '0';
  }

  const doc = () => frame.contentDocument;
  const q = (selector) => doc().querySelector(selector);
  const byText = (selector, text) =>
    [...doc().querySelectorAll(selector)].find((node) => node.textContent.trim() === text) ?? null;

  async function waitFor(find, label, limit = 8000) {
    for (let waited = 0; waited <= limit; waited += 50) {
      const found = find();
      if (found) return found;
      await sleep(50);
    }
    throw new Error(`director: timed out waiting for ${label}`);
  }

  const scrollParent = (node) => {
    for (let el = node.parentElement; el; el = el.parentElement) {
      const overflow = frame.contentWindow.getComputedStyle(el).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el;
    }
    return null;
  };

  async function reveal(node) {
    const box = scrollParent(node);
    if (!box) return;
    const outer = box.getBoundingClientRect();
    const inner = node.getBoundingClientRect();
    const margin = 64;
    if (inner.top >= outer.top + margin && inner.bottom <= outer.bottom - margin) return;
    const start = box.scrollTop;
    const target = start + (inner.top - outer.top) - (outer.height - inner.height) / 2;
    await animate(500, (t) => { box.scrollTop = start + (target - start) * t; });
  }

  function centre(node) {
    const outer = frame.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    return { x: outer.left + r.left + r.width / 2, y: outer.top + r.top + r.height / 2 };
  }

  async function click(find, label, { hold = 320 } = {}) {
    const node = await waitFor(find, label);
    await reveal(node);
    const target = centre(node);
    await moveTo(target.x + 2, target.y + 1);
    pressEffect();
    await sleep(85);
    node.click();
    await sleep(hold);
  }

  const fade = (ms, from, to) => animate(ms, (t) => {
    win.style.opacity = String(from + (to - from) * t);
  }, easeOut);

  async function scene() {
    while (window.__demoHold) await tick(20);
    paint();
    await waitFor(() => doc() && doc().readyState === 'complete' && q('#smart-scan-btn'), 'Smart Scan view');
    await sleep(350);
    await fade(450, 0, 1);
    cursor.style.opacity = '1';
    await sleep(500);

    // 1. Smart Scan: 1-click scan across Cleaner, Leftovers, Large Files & Background Items.
    await click(() => q('#smart-scan-btn'), 'Scan Mac button', { hold: 200 });
    await waitFor(() => byText('#view-smart h2', 'Smart Scan complete'), 'Smart Scan results');
    await sleep(1600);

    // 2. Uninstaller: real icons, Reset App toggle, then dry-run uninstall of Pixel Forge.
    await click(() => q('#nav-uninstaller'), 'Uninstaller nav', { hold: 500 });
    await click(() => byText('.app-row .app-name', 'Pixel Forge'), 'Pixel Forge row', { hold: 200 });
    await waitFor(() => byText('.detail-scroll h2', 'Pixel Forge'), 'Pixel Forge scan');
    await sleep(850);
    await click(() => byText('.segmented button', 'Reset app'), 'Reset app preset', { hold: 850 });
    await click(() => byText('.segmented button', 'Everything'), 'Everything preset', { hold: 500 });
    await click(() => q('#uninstall'), 'Uninstall button', { hold: 200 });
    await waitFor(() => byText('#sheet button', 'Move to Trash'), 'dry-run confirmation');
    await sleep(1400);
    await click(() => byText('#sheet button', 'Move to Trash'), 'Move to Trash', { hold: 200 });
    await waitFor(() => byText('#sheet button', 'Done'), 'uninstall report', 12000);
    await sleep(1200);
    await click(() => byText('#sheet button', 'Done'), 'Done button', { hold: 900 });

    // 3. Space Lens: proportional size bars + folder drill-down.
    await click(() => q('#nav-space'), 'Space Lens nav', { hold: 300 });
    await waitFor(() => byText('.space-name-btn', 'Workspace'), 'Space Lens entries');
    await sleep(900);
    await click(() => byText('.space-name-btn', 'Workspace'), 'Workspace drill-down', { hold: 1100 });

    // 4. Large & Old Files: filter by Installers.
    await click(() => q('#nav-large'), 'Large Files nav', { hold: 500 });
    await waitFor(() => q('#view-large .chip'), 'Large Files chips');
    await sleep(750);
    await click(() => [...doc().querySelectorAll('#view-large .chip')].find((c) => c.textContent.startsWith('Installers')), 'Installers chip', { hold: 1100 });

    // 5. Background Items: show orphaned & running agents.
    await click(() => q('#nav-startup'), 'Background Items nav', { hold: 1300 });

    // 6. History: expand newest batch showing restorable items, then return to Smart Scan.
    await click(() => q('#nav-history'), 'History nav', { hold: 400 });
    await waitFor(() => q('#view-history .disclosure'), 'history batch');
    await click(() => q('#view-history .disclosure'), 'expand newest batch', { hold: 1300 });

    await click(() => q('#nav-smart'), 'Smart Scan nav', { hold: 700 });
    cursor.style.opacity = '0';
    await fade(450, 1, 0);
    await sleep(250);
  }

  window.__demoDone = false;
  window.__demoError = null;
  window.__demoLength = 0;
  scene().then(
    () => {
      window.__demoLength = elapsed;
      window.__demoDone = true;
    },
    (error) => {
      window.__demoError = String(error && error.message ? error.message : error);
      window.__demoDone = true;
    },
  );
})();
