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

// A landscape browser may already exclude one or both safe-area strips
// from the page. Only count an exact match; a smaller window alone is not
// evidence that the browser has cleared a cutout.
export function browserGutters(displayWidth, layoutWidth, left, right, angle) {
  const missing = displayWidth - layoutWidth;
  const matches = size => size > 0 && Math.abs(missing - size) <= 1;
  if (matches(left + right)) return [left, right];
  if (matches(left) && (!matches(right) || angle === 90)) return [left, 0];
  if (matches(right) && (!matches(left) || angle === 270 || angle === -90)) return [0, right];
  return [0, 0];
}

// The visual viewport can temporarily describe the previous orientation. It
// may narrow the visible area, but cannot enlarge the layout's hit-test area.
export function observeTouchViewport(refresh) {
  const touch = matchMedia('(pointer: coarse)');
  const viewport = window.visualViewport;
  const landscape = matchMedia('(orientation: landscape)');
  const meta = document.querySelector('meta[name="viewport"]');
  const chromeIOS = /\bCriOS\//.test(navigator.userAgent);
  const diagnostics = new URLSearchParams(location.search).get('viewport-debug') === '1'
    ? createViewportReadout() : null;
  let pending = false, last = '', timer;
  function sync() {
    pending = false;
    if (!touch.matches && !last) return;
    // A browser can fit a page at less than 1x. Leave user zoom alone.
    if (touch.matches && viewport && (viewport.scale > 1.01 || !viewport.width || !viewport.height)) {
      diagnostics?.();
      return;
    }
    const visible = touch.matches && viewport;
    const layoutWidth = document.documentElement.clientWidth;
    const width = visible ? Math.min(layoutWidth, Math.round(visible.width)) : layoutWidth;
    const height = visible ? Math.round(visible.height) : innerHeight;
    // A stale scroll offset cannot hide an edge when the full axis is visible.
    const left = visible ? Math.max(0, Math.min(layoutWidth - width, Math.round(visible.offsetLeft))) : 0;
    const top = visible ? Math.max(0, Math.min(innerHeight - height, Math.round(visible.offsetTop))) : 0;
    const style = getComputedStyle(document.body);
    const safe = ['left', 'right', 'top', 'bottom'].map(side => parseFloat(style.getPropertyValue(`--safe-${side}`)));
    const angle = screen.orientation?.angle || window.orientation ||
      ({'landscape-primary': 90, 'landscape-secondary': 270}[screen.orientation?.type] ?? 0);
    const [outsideLeft, outsideRight] = touch.matches && landscape.matches
      ? browserGutters(Math.max(screen.width, screen.height), layoutWidth, safe[0], safe[1], angle)
      : [0, 0];
    const edges = {
      'outside-left': outsideLeft, 'outside-right': outsideRight,
      'view-left': left, 'view-top': top,
      'view-right': layoutWidth - width - left, 'view-bottom': Math.max(0, innerHeight - height - top),
      'paint-height': height > innerHeight ? height : 0,
    };
    const key = touch.matches ? [layoutWidth, innerWidth, innerHeight, angle, ...safe, ...Object.values(edges)].join(':') : '';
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
  // Some mobile browsers finalize their insets after the last resize event.
  // Sample for 1.2 s, restarting the bounded sequence on a new transition.
  function settle() {
    clearTimeout(timer);
    if (document.hidden) return;
    schedule();
    if (!touch.matches) return;
    function check(delay) {
      timer = setTimeout(() => {
        schedule();
        if (delay < 640) check(delay * 2);
      }, delay);
    }
    check(80);
  }
  function restore() {
    // Chrome on iOS observes viewport meta mutations to update its native
    // web view. Reannounce cover once per landscape entry, never on resize.
    if (chromeIOS && touch.matches && landscape.matches && meta?.content.includes('viewport-fit=cover') &&
        (!viewport || viewport.scale <= 1.01)) {
      meta.setAttribute('content', meta.content);
    }
    settle();
  }
  touch.addEventListener('change', settle);
  landscape.addEventListener('change', restore);
  window.addEventListener('pageshow', restore);
  window.addEventListener('pagehide', () => clearTimeout(timer));
  document.addEventListener('visibilitychange', settle);
  window.addEventListener('resize', settle);
  window.addEventListener('orientationchange', settle);
  window.screen.orientation?.addEventListener('change', settle);
  viewport?.addEventListener('resize', settle);
  viewport?.addEventListener('scroll', settle);
  sync();
  if (document.readyState === 'complete') restore();
  return settle;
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
    panel.textContent = `Screen ${screen.width}×${screen.height}  Layout ${document.documentElement.clientWidth}  Window ${innerWidth}\n` +
      `Visible ${v ? `${Math.round(v.width)} @${Math.round(v.offsetLeft)} ×${v.scale.toFixed(2)}` : 'n/a'}  Safe ${pair('safe')}  Outside ${pair('outside')}\n` +
      `${menu ? 'Gear' : 'Field'} ${Math.round(rect.left)}–${Math.round(rect.right)}  View ${pair('view')} ${menu ? tap : ''}`;
  };
  document.addEventListener('pointerdown', event => {
    if (!document.querySelector('#overlay').getClientRects().length) return;
    tap = `Tap ${Math.round(event.clientX)} ${event.target.closest('#start-navigation') ? 'gear' : 'other'}`;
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
