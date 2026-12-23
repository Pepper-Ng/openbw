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

// Browser chrome can change the visible rectangle without resizing the layout
// viewport. Paint to the larger extent, but keep controls in the visible part.
export function observeTouchViewport(refresh) {
  const touch = matchMedia('(pointer: coarse)');
  const viewport = window.visualViewport;
  let pending = false, last = '';
  function sync() {
    pending = false;
    if (!touch.matches && !last) return;
    // Leave pinch zoom and panning to the browser.
    if (touch.matches && viewport && (Math.abs(viewport.scale - 1) > .01 || !viewport.width || !viewport.height)) return;
    const visible = touch.matches && viewport;
    const left = visible ? Math.max(0, Math.round(visible.offsetLeft)) : 0;
    const top = visible ? Math.max(0, Math.round(visible.offsetTop)) : 0;
    const right = visible ? left + Math.round(visible.width) : innerWidth;
    const bottom = visible ? top + Math.round(visible.height) : innerHeight;
    const edges = {
      'view-left': left, 'view-top': top,
      'view-right': Math.max(0, innerWidth - right), 'view-bottom': Math.max(0, innerHeight - bottom),
      'paint-width': right > innerWidth ? right : 0, 'paint-height': bottom > innerHeight ? bottom : 0,
    };
    const key = touch.matches ? [innerWidth, innerHeight, ...Object.values(edges)].join(':') : '';
    if (key === last) return;
    last = key;
    for (const [name, value] of Object.entries(edges)) {
      if (value) document.body.style.setProperty(`--${name}`, `${value}px`);
      else document.body.style.removeProperty(`--${name}`);
    }
    refresh();
  }
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(sync);
  }
  function restore() {
    if (touch.matches) last = '';
    schedule();
  }
  touch.addEventListener('change', restore);
  window.addEventListener('pageshow', restore);
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', restore);
  window.screen.orientation?.addEventListener('change', restore);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  sync();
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
