// Keep the button and its event target stable when a different icon changes.
export function setIcon(button, name) {
  const current = button.querySelector('[data-lucide]');
  if (current?.localName === 'svg' && current.dataset.lucide === name) return;
  const key = name.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join('');
  const definition = window.lucide?.icons[key];
  if (!definition) {
    console.warn(`Missing interface icon: ${name}`);
    return;
  }
  const svg = window.lucide.createElement(definition);
  svg.dataset.lucide = name;
  svg.setAttribute('aria-hidden', 'true');
  if (current?.className) svg.setAttribute('class', current.getAttribute('class') || '');
  if (current) current.replaceWith(svg);
  else button.prepend(svg);
}

export function renderIcons(root) {
  for (const icon of root.querySelectorAll('i[data-lucide]')) setIcon(icon.parentElement, icon.dataset.lucide);
}

// Count only exact matches. Browser bars can also reduce the page width.
export function browserGutters(displayWidth, pageWidth, left, right, angle) {
  const missing = displayWidth - pageWidth;
  const matches = size => size > 0 && Math.abs(missing - size) <= 1;
  if (matches(left + right)) return [left, right];
  if (matches(left) && (!matches(right) || angle === 90)) return [left, 0];
  if (matches(right) && (!matches(left) || angle === 270 || angle === -90)) return [0, right];
  return [0, 0];
}

// Chrome can paint beyond the last tappable column of the Campaign menu.
// That limit is not a cutout and does not describe the visible battlefield.
export function touchBounds(paintWidth, clientWidth, visualWidth, offsetLeft) {
  const width = Math.min(paintWidth, Math.round(visualWidth));
  const left = Math.max(0, Math.min(paintWidth - width, Math.round(offsetLeft)));
  const right = paintWidth - left - width;
  return {left, right, menuRight: Math.max(right, paintWidth - clientWidth)};
}

export function observeTouchViewport(refresh) {
  const touch = matchMedia('(pointer: coarse)');
  const viewport = window.visualViewport;
  const landscape = matchMedia('(orientation: landscape)');
  const root = document.documentElement;
  const surface = document.getElementById('wrap');
  const diagnostics = root.dataset.viewportTest || new URLSearchParams(location.search).get('viewport-debug') === '1'
    ? createViewportReadout() : null;
  let pending = false, last = '', timer;
  function sync() {
    pending = false;
    if (!touch.matches && !last) {
      diagnostics?.();
      return;
    }
    // A browser can fit a page at less than 1x. Leave user zoom alone.
    if (touch.matches && viewport && (viewport.scale > 1.01 || !viewport.width || !viewport.height)) {
      diagnostics?.();
      return;
    }
    const visible = touch.matches && viewport;
    const paintWidth = surface.clientWidth;
    const {left, right, menuRight} = touchBounds(paintWidth, root.clientWidth,
      visible ? visible.width : paintWidth, visible ? visible.offsetLeft : 0);
    const height = visible ? Math.round(visible.height) : innerHeight;
    const top = visible ? Math.max(0, Math.min(innerHeight - height, Math.round(visible.offsetTop))) : 0;
    const style = getComputedStyle(document.body);
    const safe = ['left', 'right', 'top', 'bottom'].map(side => parseFloat(style.getPropertyValue(`--safe-${side}`)));
    const angle = screen.orientation?.angle || window.orientation ||
      ({'landscape-primary': 90, 'landscape-secondary': 270}[screen.orientation?.type] ?? 0);
    const [outsideLeft, outsideRight] = touch.matches && landscape.matches
      ? browserGutters(Math.max(screen.width, screen.height), paintWidth, safe[0], safe[1], angle)
      : [0, 0];
    const edges = {
      'outside-left': outsideLeft, 'outside-right': outsideRight,
      'view-left': left, 'view-top': top, 'menu-right': menuRight,
      'view-right': right, 'view-bottom': Math.max(0, innerHeight - height - top),
      'paint-height': height > innerHeight ? height : 0,
    };
    const key = touch.matches ? [paintWidth, root.clientWidth, innerWidth, innerHeight, angle, ...safe, ...Object.values(edges)].join(':') : '';
    if (key === last) return;
    last = key;
    document.body.dataset.viewportAngle = String(angle);
    for (const [name, value] of Object.entries(edges)) {
      if (value) document.body.style.setProperty(`--${name}`, `${value}px`);
      else document.body.style.removeProperty(`--${name}`);
    }
    refresh();
    diagnostics?.();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(sync);
  }
  // The visual viewport can settle silently, even with unchanged element sizes.
  function settle() {
    clearTimeout(timer);
    if (document.hidden) return;
    schedule();
    if (touch.matches) timer = setTimeout(schedule, 1200);
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(root);
  observer.observe(surface);
  touch.addEventListener('change', settle);
  landscape.addEventListener('change', settle);
  window.addEventListener('pageshow', settle);
  window.addEventListener('pagehide', () => clearTimeout(timer));
  document.addEventListener('visibilitychange', settle);
  window.addEventListener('resize', settle);
  window.addEventListener('orientationchange', settle);
  window.screen.orientation?.addEventListener('change', settle);
  viewport?.addEventListener('resize', settle);
  viewport?.addEventListener('scroll', settle);
  sync();
  if (document.readyState === 'complete') settle();
}

// Match the game's in-place start and fresh menu return without loading a mission.
export function showViewportTest() {
  const root = document.documentElement;
  const controls = document.createElement('nav');
  controls.id = 'viewport-test';
  controls.innerHTML = `
    <strong></strong>
    <button type="button" id="viewport-left">Left</button>
    <button type="button" id="viewport-right">Right</button>
    <button type="button" id="viewport-switch"></button>
    <a href="?campaign=1">Exit test</a>`;
  document.body.append(controls);
  const button = document.getElementById('viewport-switch');
  function render() {
    const game = root.dataset.viewportTest === 'game';
    document.title = `Viewport test: ${game ? 'Game' : 'Menu'}`;
    controls.querySelector('strong').textContent = game ? 'Game test' : 'Menu test';
    button.textContent = game ? 'Return to menu test' : 'Open game test';
  }
  button.onclick = () => {
    if (root.dataset.viewportTest === 'game') return location.replace('?viewport-test=menu');
    history.replaceState(null, '', '?viewport-test=game');
    root.dataset.viewportTest = 'game';
    render();
  };
  render();
  observeTouchViewport(() => {});
}

// Opt-in, on-device geometry for browser-specific layout and touch reports.
function createViewportReadout() {
  const panel = document.createElement('div');
  panel.id = 'viewport-readout';
  panel.setAttribute('aria-hidden', 'true');
  document.body.append(panel);
  let tap = '';
  const show = () => {
    const style = getComputedStyle(document.body), v = window.visualViewport;
    const pair = prefix => ['left', 'right'].map(side => parseFloat(style.getPropertyValue(`--${prefix}-${side}`)) || 0).join('/');
    const menu = document.querySelector('#overlay').getClientRects().length;
    const rect = document.querySelector(menu ? '#start-navigation button' : '#screen').getBoundingClientRect();
    const fit = document.querySelector('meta[name="viewport"]').content.includes('viewport-fit=cover') ? 'cover' : 'auto';
    panel.textContent = `Screen ${screen.width}×${screen.height}  Layout ${document.documentElement.clientWidth}  Window ${innerWidth}  Fit ${fit}\n` +
      `Visible ${v ? `${Math.round(v.width)} @${Math.round(v.offsetLeft)} ×${v.scale.toFixed(2)}` : 'n/a'}  Safe ${pair('safe')}  Outside ${pair('outside')}\n` +
      `${menu ? 'Gear' : 'Field'} ${Math.round(rect.left)}–${Math.round(rect.right)}  View ${pair('view')}  Menu R ${parseFloat(style.getPropertyValue('--menu-right')) || 0}\n` +
      `Angle ${document.body.dataset.viewportAngle ?? screen.orientation?.angle ?? 'n/a'}  Scroll ${Math.round(window.scrollX)}  ${tap}`;
  };
  document.addEventListener('pointerdown', event => {
    const edge = event.target.closest('#viewport-left, #viewport-right');
    const target = edge ? edge.textContent : event.target.closest('#start-navigation') ? 'gear' :
      event.target.closest('#card button') ? 'command' : 'other';
    tap = `Tap ${Math.round(event.clientX)} ${target}`;
    show();
  }, {capture: true, passive: true});
  const observer = new ResizeObserver(show);
  for (const id of ['overlay', 'screen', 'start-header']) observer.observe(document.getElementById(id));
  return show;
}

export function createMouseCapture(canvas, checkbox, fullscreen, blocked) {
  const locked = () => document.pointerLockElement === canvas;
  let pending = false;
  let releasing = false;
  const save = () => {
    try { localStorage.setItem('openbw-mouselock', checkbox.checked ? '1' : '0'); }
    catch (error) { console.warn('Cannot remember mouse capture preference', error); }
  };
  try { checkbox.checked = localStorage.getItem('openbw-mouselock') === '1'; }
  catch (error) { console.warn('Cannot read mouse capture preference', error); }
  const wanted = () => checkbox.checked && !blocked();
  function release() {
    if (locked() && !releasing) {
      releasing = true;
      document.exitPointerLock();
    }
  }
  async function request() {
    if (!wanted() || pending || locked() || !canvas.requestPointerLock) return;
    pending = true;
    try { await canvas.requestPointerLock(); }
    catch (error) { console.warn('Mouse capture unavailable; using the system pointer', error); }
    finally { pending = false; }
  }
  checkbox.onchange = () => {
    save();
    if (!checkbox.checked) release();
  };
  document.addEventListener('pointerlockchange', () => {
    if (locked()) {
      if (!wanted()) release();
    } else {
      // Esc is an explicit opt-out. Opening a menu is only a suspension.
      if (!releasing && !fullscreen() && checkbox.checked && !blocked()) {
        checkbox.checked = false;
        save();
      }
      releasing = false;
    }
  });
  canvas.addEventListener('click', event => {
    if (event.isTrusted) request();
  });
  return { locked, release };
}

// A single floating tooltip avoids clipping inside scrolling command grids.
export function createHudTips(root, delay = () => 0) {
  const tip = document.createElement('div');
  tip.id = 'hud-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  let owner, timer;
  const hide = () => {
    clearTimeout(timer);
    if (owner) {
      const ids = owner.getAttribute('aria-describedby')?.split(/\s+/).filter(id => id !== tip.id);
      if (ids?.length) owner.setAttribute('aria-describedby', ids.join(' '));
      else owner.removeAttribute('aria-describedby');
    }
    owner = null;
    tip.hidden = true;
  };
  const show = (target, immediate = false) => {
    const button = target?.closest('#card .cmd, #topbar button, #status .q, #play-shortcuts button');
    if (!button) { hide(); return; }
    if (owner === button) return;
    hide();
    if (!immediate && delay()) {
      timer = setTimeout(() => { if (button.isConnected) show(button, true); }, delay());
      return;
    }
    const content = button.querySelector('.cost');
    if (content) tip.replaceChildren(...Array.from(content.childNodes, node => node.cloneNode(true)));
    else tip.textContent = button.title || button.ariaLabel;
    if (!tip.textContent) return;
    owner = button;
    button.setAttribute('aria-describedby', [button.getAttribute('aria-describedby'), tip.id].filter(Boolean).join(' '));
    tip.hidden = false;
    const rect = button.getBoundingClientRect();
    const left = rect.left + (rect.width - tip.offsetWidth) / 2;
    const above = rect.top - tip.offsetHeight - 8;
    tip.style.left = `${Math.max(4, Math.min(left, innerWidth - tip.offsetWidth - 4))}px`;
    tip.style.top = `${above >= 4 ? above : Math.max(4, Math.min(rect.bottom + 8, innerHeight - tip.offsetHeight - 4))}px`;
  };
  root.addEventListener('pointerover', event => {
    if (!document.pointerLockElement && event.pointerType === 'mouse') show(event.target);
  });
  root.addEventListener('focusin', event => {
    if (event.target.matches(':focus-visible') && !matchMedia('(pointer: coarse)').matches) show(event.target, true);
  });
  root.addEventListener('focusout', hide);
  root.addEventListener('click', hide, true);
  root.addEventListener('pointerleave', hide);
  root.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  return { show, hide, clearWithin(element) { if (owner && element.contains(owner)) hide(); } };
}
