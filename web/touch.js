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

export function createTouchModes() {
  const exit = $('active-mode');
  const controls = {queue: $('touch-queue'), inspect: $('touch-info')};
  const shortcuts = {queue: $('quick-queue'), inspect: $('quick-details')};
  let active = '';
  function set(mode) {
    if (mode && controls[mode].hidden) return;
    active = mode;
    for (const name of Object.keys(controls))
      controls[name].ariaPressed = shortcuts[name].ariaPressed = String(mode === name);
    for (const cmd of document.querySelectorAll('#card .inspect')) {
      cmd.classList.remove('inspect');
      cmd.ariaExpanded = 'false';
    }
    exit.hidden = !mode;
    exit.textContent = mode ? `${mode === 'queue' ? 'Queue' : 'Inspect'} ×` : '';
    exit.ariaLabel = `Exit ${mode} mode`;
    exit.dispatchEvent(new Event('modechange'));
  }
  exit.onclick = () => set('');
  for (const name of Object.keys(controls)) {
    controls[name].onclick = () => set(active === name ? '' : name);
    controls[name].hidden = shortcuts[name].hidden = true;
  }
  return {
    get queue() { return active === 'queue'; },
    get inspect() { return active === 'inspect'; },
    reset() { if (active) set(''); },
    update(canQueue, canInspect) {
      if (controls.queue.hidden === !canQueue && controls.inspect.hidden === !canInspect) return;
      controls.queue.hidden = shortcuts.queue.hidden = !canQueue;
      controls.inspect.hidden = shortcuts.inspect.hidden = !canInspect;
      if (active && controls[active].hidden) set('');
      else exit.dispatchEvent(new Event('modechange'));
    },
  };
}

export function resolveTouchAction(engine, prefs, px, py, held, queued) {
  const mechanical = ['inherit','select','follow','repair'].indexOf(prefs.mechanical);
  const result = engine.openbw_touch_context?.(px, py, held, queued, prefs.resume === 'resume',
    ['select','heal','follow'].indexOf(prefs.heal), prefs.board === 'enter', prefs.friendly === 'follow',
    ['gather','select','move'].indexOf(prefs.resource), mechanical);
  if (result) return result;
  const worker = engine.openbw_touch_scv?.(px, py, ['repair','enter','select'].indexOf(prefs.scvTap), held, queued);
  if (worker) return worker;
  return !held && prefs.groundTap === 'attack-move' && engine.openbw_touch_attack_move?.(px, py, queued) ? 2 : 0;
}

export function setupTouch({ options, engine, menu, enabled, inGame, session, modes, read, notify, visibilityChanged }) {
  const card = $('card'), panel = $('quick-panel'), tools = $('touch-tools');
  const detail = $('command-detail');
  const layoutBuildings = createBuildTray(card, options, enabled);
  let detailTimer, holdTimer, held = false, lastTitleTap = 0, pressX = 0, pressY = 0;
  const haptic = () => {
    if (options.resolved.haptics === 'on') navigator.vibrate?.(20);
  };
  const collapse = () => {
    $('quick-shield').hidden = panel.hidden = true;
    tools.ariaExpanded = 'false';
  };
  function showHud() {
    if (!document.body.classList.contains('hud-hidden')) return;
    document.body.classList.remove('hud-hidden');
    $('restore-hud').hidden = true;
    visibilityChanged();
  }
  const clear = () => {
    collapse();
    clearTimeout(holdTimer);
    detail.hidden = true;
  };
  tools.onclick = event => {
    event.stopPropagation();
    menu.close();
    $('quick-shield').hidden = panel.hidden = !panel.hidden;
    tools.ariaExpanded = String(!panel.hidden);
  };
  $('quick-shield').onclick = collapse;
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    collapse();
    tools.focus();
  }, true);
  $('quick-queue').onclick = () => { $('touch-queue').click(); collapse(); };
  $('quick-details').onclick = () => { $('touch-info').click(); collapse(); };
  let following = false, hadSelection = false, lastHint = '', nextHint = 0;
  const follow = value => {
    following = value;
    $('quick-follow').ariaPressed = String(value);
    updateFavorite();
  };
  const selected = () => !!$('wires').childElementCount;
  $('quick-follow').onclick = () => {
    collapse();
    if (!selected()) return notify('Select a unit to follow');
    follow(!following);
    if (following) notify('Following selection · drag to stop');
  };
  $('screen').addEventListener('touchmove', () => { if (following) follow(false); }, {passive:true});
  for (const [id, action, error] of [['clear', 0, 'Cancel targeting first'], ['army', 1, 'No combat units in view'],
    ['worker', 2, 'No idle worker available']]) {
    $(`quick-${id}`).onclick = () => {
      collapse();
      modes.reset();
      if (!engine.openbw_touch_select?.(action)) notify(error);
      else hadSelection = false;
    };
  }
  $('quick-hide').onclick = () => {
    collapse();
    modes.reset();
    document.body.classList.add('hud-hidden');
    $('restore-hud').hidden = false;
    visibilityChanged();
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
    const toggle = name === 'queue' || name === 'details';
    favorite.disabled = toggle && action.hidden;
    if (toggle) favorite.ariaPressed = action.ariaPressed;
    else if (name === 'follow') favorite.ariaPressed = String(following);
    else favorite.removeAttribute('aria-pressed');
  }
  favorite.onclick = event => {
    event.stopPropagation();
    menu.close();
    $(`quick-${favorite.dataset.action}`).click();
    updateFavorite();
  };
  $('active-mode').addEventListener('modechange', updateFavorite);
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
    if (!event.target.closest('#quick-panel,#quick-shield,#touch-tools')) collapse();
    if (!event.target.closest('#command-detail')) detail.hidden = true;
  }, true);
  card.addEventListener('pointerdown', event => {
    if (!enabled() || event.pointerType === 'mouse') return;
    pressX = event.clientX;
    pressY = event.clientY;
    held = false;
    clearTimeout(holdTimer);
    const cmd = event.target.closest('.cmd');
    if (!cmd || options.resolved.holdDetails !== 'on' || /^(ui-|back:|confirm:)/.test(cmd.dataset.command)) return;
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
    }, options.resolved.holdMs);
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
    const heading = event.target.closest('.card-heading');
    if (heading) {
      const now = performance.now();
      if (lastTitleTap && now - lastTitleTap < 400) {
        engine.openbw_center_selection?.();
        detail.hidden = true;
        lastTitleTap = 0;
      } else {
        lastTitleTap = now;
        const stats = heading.querySelector('.unit-stats');
        if (stats) {
          clearTimeout(detailTimer);
          const title = document.createElement('div');
          title.className = 'd';
          title.textContent = heading.querySelector('.title').textContent;
          detail.replaceChildren(title);
          for (const field of heading.querySelectorAll('.stat,.fx,.unit-stat')) {
            const row = document.createElement('div');
            row.textContent = field.title || field.textContent;
            detail.append(row);
          }
          detail.hidden = false;
          detailTimer = setTimeout(() => { detail.hidden = true; }, 5000);
        }
      }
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
  const hint = $('target-hint'), lens = $('placement-lens'), grid = $('placement-grid'), screen = $('screen');
  function frame(now, cursor) {
    if (!enabled() || !inGame()) {
      hint.hidden = lens.hidden = grid.hidden = true;
      return;
    }
    const prefs = options.resolved;
    const targeting = [1,2,4].includes(cursor);
    if (!selected() && following) follow(false);
    if (!selected() && hadSelection && !session.link && prefs.idleAssist === 'on' && !targeting && !menu.isOpen)
      engine.openbw_idle_workers?.(1);
    hadSelection = selected();
    if (!targeting) {
      if (!hint.hidden || !grid.hidden || !lens.hidden) hint.hidden = lens.hidden = grid.hidden = true;
      nextHint = 0;
      return;
    }
    if (now < nextHint) return;
    nextHint = now + 65;
    const text = engine.openbw_target_hint ? read(engine.openbw_target_hint()) : '';
    if (text !== lastHint) hint.textContent = lastHint = text;
    hint.hidden = !text;
    grid.hidden = cursor !== 2 || prefs.grid !== 'on';
    lens.hidden = cursor !== 2 || prefs.lens !== 'on' || !(engine.openbw_placement_flags?.() & 4);
    if (lens.hidden && grid.hidden) return;
    const view = engine.openbw_placement_point(2);
    if (!grid.hidden) {
      const bounds = screen.getBoundingClientRect(), k = bounds.width / view;
      Object.assign(grid.style, {left:`${bounds.left}px`, top:`${bounds.top}px`, width:`${bounds.width}px`,
        height:`${bounds.height}px`, backgroundSize:`${32*k}px ${32*k}px`,
        backgroundPosition:`${-engine.openbw_camera(0)*k}px ${-engine.openbw_camera(1)*k}px`});
    }
    if (!lens.hidden) {
      const ctx = lens.getContext('2d'), scale = screen.width / view;
      ctx.clearRect(0,0,128,96);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(screen, engine.openbw_placement_point(0)*scale-32, engine.openbw_placement_point(1)*scale-24,64,48,0,0,128,96);
    }
  }
  function beforeRender() {
    if (following && enabled() && inGame() && selected() && !menu.isOpen && !options.open &&
        ![1,2,4].includes(engine.openbw_cursor())) engine.openbw_center_selection?.();
  }
  return { clear, showHud, syncWake, haptic, layoutBuildings, frame, beforeRender };
}
