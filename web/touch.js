const $ = id => document.getElementById(id);

// Reserve a column for Cancel and paging when the buildings cannot fit in two rows.
function createBuildTray(card, options, enabled) {
  let page = 0;
  const advance = document.createElement('button');
  advance.type = 'button';
  advance.className = 'cmd tray-next';
  advance.dataset.command = 'ui-tray-next';
  const count = document.createElement('span');
  const arrow = document.createElement('span');
  arrow.ariaHidden = 'true';
  arrow.textContent = '›';
  advance.append(arrow, count);
  function layout() {
    const grid = card.querySelector('.command-grid');
    if (!grid || !card.classList.contains('building-menu')) { page = 0; return; }
    const portrait = enabled() && options.resolved.buildings === 'strip' &&
      matchMedia('(orientation: portrait) and (max-width: 599px)').matches;
    if (!grid.clientWidth) return;
    const commands = [...grid.querySelectorAll('[data-building="true"]')];
    const columns = Number(getComputedStyle(grid).getPropertyValue('--tray-columns'));
    const capacity = columns * 2 - 2;
    if (!portrait || capacity <= 0 || commands.length <= capacity + 1) {
      page = 0;
      advance.remove();
      for (const command of commands) command.hidden = false;
      return;
    }
    const pages = Math.ceil(commands.length / capacity);
    page %= pages;
    commands.forEach((cmd, i) => { cmd.hidden = Math.floor(i / capacity) !== page; });
    count.textContent = `${page + 1}/${pages}`;
    advance.ariaLabel = `More buildings, page ${page + 1} of ${pages}`;
    if (advance.parentElement !== grid) grid.append(advance);
  }
  advance.onclick = event => {
    event.stopPropagation();
    page++;
    layout();
  };
  const observer = new ResizeObserver(layout);
  observer.observe(card);
  return layout;
}

export function touchMessage(text) {
  const tip = /^\s*tip\b/i.test(text);
  if (!tip) return { tip, text };
  if (/select multiple units/i.test(text)) return { tip, text: 'Hold and drag a box to select a group. Double-tap a unit to select its type.' };
  if (/right.click.*(?:mineral|gather)/is.test(text)) return { tip, text: 'Select a worker, then tap a mineral patch to gather.' };
  if (/right.click.*move/is.test(text)) return { tip, text: 'Select a unit, then tap the ground to move.' };
  return { tip, text: text.replace(/^\s*tip\s*:?\s*/i, '').trim() };
}

export function setupTouch({ options, engine, menu, enabled, inGame, session }) {
  const card = $('card'), panel = $('quick-panel'), tools = $('touch-tools');
  const detail = $('command-detail');
  const layoutBuildings = createBuildTray(card, options, enabled);
  let detailTimer, holdTimer, held = false, lastTitleTap = 0, pressX = 0, pressY = 0;
  const haptic = () => {
    if (options.resolved.haptics === 'on') navigator.vibrate?.(20);
  };
  const collapse = () => {
    panel.hidden = true;
    tools.ariaExpanded = 'false';
  };
  function showHud() {
    document.body.classList.remove('hud-hidden');
    $('restore-hud').hidden = true;
  }
  const clear = () => {
    collapse();
    clearTimeout(holdTimer);
    detail.hidden = true;
  };
  tools.onclick = event => {
    event.stopPropagation();
    menu.close();
    panel.hidden = !panel.hidden;
    tools.ariaExpanded = String(!panel.hidden);
    for (const [quick, source] of [['quick-queue', 'touch-queue'], ['quick-details', 'touch-info']]) {
      $(quick).hidden = $(source).hidden;
      $(quick).ariaPressed = $(source).ariaPressed;
    }
  };
  $('quick-queue').onclick = () => { $('touch-queue').click(); collapse(); };
  $('quick-details').onclick = () => { $('touch-info').click(); collapse(); };
  $('quick-hide').onclick = () => {
    collapse();
    document.body.classList.add('hud-hidden');
    $('restore-hud').hidden = false;
  };
  $('restore-hud').onclick = showHud;
  for (const [button, page] of [['quick-log', 'log'], ['quick-groups', 'controls']]) {
    $(button).onclick = event => { event.stopPropagation(); collapse(); menu.show(page); };
  }
  const favorite = $('touch-favorite');
  function updateFavorite() {
    const name = options.resolved.touchFavorite;
    const action = $(`quick-${name}`);
    favorite.hidden = !enabled() || !action || (name === 'log' && !session.mission);
    if (favorite.hidden) return;
    if (favorite.dataset.action !== name) {
      favorite.dataset.action = name;
      favorite.replaceChildren(action.querySelector('svg').cloneNode(true));
      favorite.title = favorite.ariaLabel = action.textContent.trim();
    }
    const toggle = name === 'queue' ? $('touch-queue') : name === 'details' ? $('touch-info') : null;
    if (toggle) favorite.ariaPressed = toggle.ariaPressed;
    else favorite.removeAttribute('aria-pressed');
  }
  favorite.onclick = event => {
    event.stopPropagation();
    menu.close();
    $(`quick-${favorite.dataset.action}`).click();
    updateFavorite();
  };
  for (const toggle of [$('touch-queue'), $('touch-info')])
    toggle.addEventListener('click', updateFavorite);
  options.subscribe(updateFavorite);
  updateFavorite();
  $('touch-objectives').onclick = event => {
    event.stopPropagation();
    menu.close();
    $('mission-objectives').open = !$('mission-objectives').open;
  };
  $('mission-objectives').addEventListener('toggle', () => {
    $('touch-objectives').ariaExpanded = String($('mission-objectives').open);
  });
  $('mission-caption').onclick = event => {
    if (!enabled()) return;
    event.stopPropagation();
    menu.show('log');
  };
  document.addEventListener('pointerdown', event => {
    if (!enabled()) return;
    if (!event.target.closest('#quick-panel,#touch-tools')) collapse();
    if (!event.target.closest('#command-detail')) detail.hidden = true;
  }, true);
  card.addEventListener('pointerdown', event => {
    if (!enabled() || event.pointerType === 'mouse') return;
    pressX = event.clientX;
    pressY = event.clientY;
    held = false;
    clearTimeout(holdTimer);
    const cmd = event.target.closest('.cmd');
    if (!cmd || options.resolved.holdDetails !== 'on' || cmd.dataset.command.startsWith('ui-')) return;
    holdTimer = setTimeout(() => {
      if (!cmd.isConnected) return;
      held = true;
      const content = cmd.querySelector('.cost');
      detail.replaceChildren();
      if (content) detail.append(...Array.from(content.childNodes, node => node.cloneNode(true)));
      else detail.textContent = cmd.ariaLabel;
      detail.hidden = false;
      clearTimeout(detailTimer);
      detailTimer = setTimeout(() => { detail.hidden = true; }, 4000);
      haptic();
    }, 450);
  });
  card.addEventListener('pointermove', event => {
    if (Math.hypot(event.clientX - pressX, event.clientY - pressY) > 8) clearTimeout(holdTimer);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    window.addEventListener(type, () => clearTimeout(holdTimer), true);
  card.addEventListener('contextmenu', event => { if (enabled()) event.preventDefault(); });
  card.addEventListener('click', event => {
    if (!enabled()) return;
    if (held && event.detail) { held = false; event.stopImmediatePropagation(); return; }
    if (event.target.closest('.card-heading')) {
      const now = performance.now();
      if (lastTitleTap && now - lastTitleTap < 400) { engine.openbw_center_selection?.(); lastTitleTap = 0; }
      else lastTitleTap = now;
    }
    if (event.target.closest('.cmd[aria-label="Confirm"][aria-disabled="false"]')) haptic();
  }, true);

  let lock, requesting = false;
  const wantWake = () => enabled() && !document.hidden && inGame() && options.resolved.wake === 'on';
  async function syncWake() {
    if (!wantWake()) {
      if (lock) { await lock.release(); lock = null; }
      return;
    }
    if (!navigator.wakeLock) { $('device-status').textContent = 'Screen wake lock is unavailable.'; return; }
    if (lock || requesting) return;
    requesting = true;
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
      if (!wantWake()) await lock.release();
      else $('device-status').textContent = '';
    } catch (error) { $('device-status').textContent = `Screen wake lock: ${error.message}`; }
    finally { requesting = false; }
  }
  document.addEventListener('visibilitychange', syncWake);
  options.subscribe(() => { clear(); showHud(); syncWake(); });
  window.addEventListener('blur', clear);
  if (session.mission) $('briefing-begin').addEventListener('click', () => queueMicrotask(syncWake));
  return { clear, showHud, syncWake, haptic, layoutBuildings };
}
