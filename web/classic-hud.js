const { classicMapSlot, createTouchConsole } = await import('./classic-touch.js' + new URL(import.meta.url).search);

export function classicHudActive(options, coarse, width, height) {
  return options.hud === 'classic' && !coarse && width >= 960 && height >= 640;
}

export function classicEdgeScrollDirection(x, y, width, height) {
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  const margin = 6;
  const dx = x < margin ? -1 : x >= width - margin ? 1 : 0;
  const dy = y < margin ? -1 : y >= height - margin ? 1 : 0;
  return [[8, 1, 2], [7, 0, 3], [6, 5, 4]][dy + 1][dx + 1];
}

const consoleHeight = 165, consoleTop = 480 - consoleHeight, unitPanelTop = 388;

export function classicHudMetrics(options, height, opening = 61) {
  const pixels = Math.floor(Math.min(consoleHeight * options.scale / 100, height * .3));
  const scale = pixels / consoleHeight;
  const overlap = Math.round(opening * scale);
  return { height: pixels, overlap, reserved: pixels - overlap, scale, minimap: Math.floor(Math.max(48, Math.min(128 * scale,
    128 * scale * options.minimap / 100))) };
}

export function classicHudLayout(width, metrics) {
  const scale = metrics.scale, extra = width - 640 * scale;
  const rect = (x, y, w, h, anchor = 'left') => ({
    x: x * scale + (anchor === 'right' ? extra : 0), y: (y - consoleTop) * scale,
    width: w * scale + (anchor === 'stretch' ? extra : 0), height: h * scale,
  });
  // Original minimap.bin, statdata.bin and statport.bin coordinates.
  return {
    map: rect(classicMapSlot.x, classicMapSlot.y, classicMapSlot.size, classicMapSlot.size),
    menu: rect(3, 320, 64, 24),
    info: rect(160, unitPanelTop, 240, 88, 'stretch'),
    portrait: rect(413, 410, 60, 56, 'right'),
    commands: rect(505, 359, 130, 116, 'right'),
    slices: [
      [0, consoleTop, 320, consoleHeight, 0, 0, 320 * scale, metrics.height],
      [320, consoleTop, 1, consoleHeight, 320 * scale, 0, scale + extra, metrics.height],
      [321, consoleTop, 319, consoleHeight, width - 319 * scale, 0, 319 * scale, metrics.height],
    ],
  };
}

function opaqueRows(rgba, width, firstRow, height) {
  const start = width * firstRow;
  const rows = [];
  for (let y = 0; y < height; y++) {
    const spans = [];
    let left = -1;
    for (let x = 0; x <= width; x++) {
      const opaque = x < width && rgba[(start + y * width + x) * 4 + 3] !== 0;
      if (opaque && left < 0) left = x;
      if (!opaque && left >= 0) { spans.push([left, x]); left = -1; }
    }
    rows.push(spans);
  }
  return rows;
}

export function classicFrameShape(rgba, width, height) {
  if (width !== 640 || height !== 480 || rgba.length !== width * height * 4)
    throw new Error('Unsupported classic console image.');
  const start = width * consoleTop, queue = new Int32Array(width * consoleHeight);
  let head = 0, tail = 0;
  const visit = pixel => {
    const offset = (start + pixel) * 4;
    if (rgba[offset + 3] && !rgba[offset] && !rgba[offset + 1] && !rgba[offset + 2]) {
      rgba[offset + 3] = 0;
      queue[tail++] = pixel;
    }
  };
  // Only the black region connected to the upper edge is the battlefield opening.
  for (let x = 0; x < width; x++) visit(x);
  let opening = 0;
  while (head < tail) {
    const pixel = queue[head++], x = pixel % width, y = Math.floor(pixel / width);
    opening = Math.max(opening, y + 1);
    if (x) visit(pixel - 1);
    if (x + 1 < width) visit(pixel + 1);
    if (y) visit(pixel - width);
    if (y + 1 < consoleHeight) visit(pixel + width);
  }
  // The opening also has near-black navy shadows. Trim only its leading backdrop,
  // stopping at the visible frame or the unit panel, so enclosed dark details stay opaque.
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < consoleHeight && !rgba[(start + y * width + x) * 4 + 3]) y++;
    if (!y) continue;
    while (y < unitPanelTop - consoleTop) {
      const offset = (start + y * width + x) * 4;
      if (Math.max(rgba[offset], rgba[offset + 1], rgba[offset + 2]) > 32) break;
      rgba[offset + 3] = 0;
      y++;
    }
    opening = Math.max(opening, y);
  }
  return { opening };
}

export function classicCommandPage(rows, requested, slots = 9) {
  if (rows.length <= slots) return { rows, page: 0, pages: 1 };
  const cancel = rows.find(row => row.split('\t')[0] === '\x1b');
  const commands = rows.filter(row => row !== cancel);
  const capacity = slots - (cancel ? 3 : 2);
  const pages = Math.ceil(commands.length / capacity);
  const page = Math.max(0, Math.min(pages - 1, requested));
  const result = commands.slice(page * capacity, (page + 1) * capacity);
  const synthetic = (id, label, enabled) => ['', label, enabled ? '1' : '0', '-1', '0', '0', '1', '', '', '0', id].join('\t');
  while (result.length < capacity) result.push(synthetic('ui-slot', '', false));
  result.push(synthetic('ui-page-prev', 'Prev', page > 0), synthetic('ui-page-next', 'Next', page < pages - 1));
  if (cancel) result.push(cancel);
  return { rows: result, page, pages };
}

// Pixel-art radio operators respond to local input, independently of audio playback.
function createRadio(canvas) {
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let previous = '', lastOrder = 0, nextFrame = 0, responseUntil = 0;
  const rect = (color, x, y, w, h) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  function draw(type, frame, responding) {
    const hue = (type * 137 + 184) % 360;
    const shadow = `hsl(${hue} 32% 22%)`, shell = `hsl(${hue} 44% 45%)`;
    const light = `hsl(${hue} 74% 79%)`, signal = responding ? '#ffdb8e' : '#a1ffec';
    const dark = '#07131e';
    rect(dark, 0, 0, 60, 56);
    for (let i = 0; i < 56; i += 7) rect('#142732', 0, i, 60, 1);
    rect(shadow, 5, 47, 50, 9);
    rect(shell, 11, 44, 38, 5);
    rect(dark, 21, 41, 18, 15);
    for (let i = 0; i < 3; i++) rect(shadow, 23, 45 + i * 4, 14, 2);
    ctx.save();
    ctx.translate(Math.round(1.5 * Math.sin(frame / 18)), Math.round(Math.sin(frame / 7)));
    const variant = type % 3;
    if (variant === 0) {
      rect(shell, 45, 4, 2, 20);
      rect(signal, 44, 3, 4, 3);
    } else if (variant === 1) {
      for (const x of [13, 41]) rect(shell, x, 4, 6, 16);
    } else {
      rect(light, 28, 3, 4, 9);
      rect(shell, 23, 6, 14, 6);
    }
    rect(shadow, 8, 20, 44, 13);
    rect(shell, 11, 15, 38, 23);
    rect(shadow, 15, 11, 30, 31);
    rect(shell, 18, 9, 24, 7);
    rect(light, 19, 9, 17, 2);
    rect(dark, 14, 17, 32, 15);
    rect('#183543', 16, 18, 28, 2);
    const blink = (frame + type) % 57 < 2;
    const glance = responding ? 0 : Math.round(2 * Math.sin(frame / 12));
    if (variant === 2) {
      rect(signal, 24 + glance, blink ? 25 : 21, 12, blink ? 1 : 8);
      if (!blink) rect(dark, 29 + glance, 22, 3, 6);
    } else {
      for (const x of [19, 34]) rect(signal, x + glance, blink ? 25 : 22, 7, blink ? 1 : 6);
    }
    rect(dark, 20, 33, 20, 10);
    for (let i = 0; i < 6; i++) {
      const h = responding ? 1 + (frame * (i + 2) + i * 3) % 7 : 1;
      rect(signal, 22 + i * 3, 38 - (h >> 1), 2, h);
    }
    ctx.restore();
    for (let i = 1; i < 56; i += 3) rect('#0002', 0, i, 60, 1);
    for (let i = 0; i < (responding ? 4 : 2); i++) rect(signal, 3 + i * 3, 9 - 2 * i, 2, 2 + i * 2);
  }
  return (type, id, order) => {
    const key = `${type}:${id}`;
    const now = performance.now();
    const changed = previous !== key || lastOrder !== order;
    if (changed) responseUntil = now + 960;
    previous = key;
    lastOrder = order;
    if (!changed && now < nextFrame) return;
    nextFrame = now + 1000 / 15;
    const responding = now < responseUntil;
    const state = responding ? 'responding' : 'idle';
    if (canvas.dataset.state !== state) canvas.dataset.state = state;
    draw(type, reduced.matches ? 10 : Math.floor(now * .015), responding);
  };
}

export function createClassicHud({ engine: x, options, race, iconURL, wireInput, createPlayer, speaking }) {
  const $ = id => document.getElementById(id);
  const console = $('classic-console'), map = $('classic-minimap'), art = $('classic-frame');
  const context = map.getContext('2d');
  const source = document.createElement('canvas'), sourceContext = source.getContext('2d');
  source.width = source.height = 0;
  let active = false, touch = false, artLoaded = false, lastArt = '', lastLayout = '', lastTitle = '', lastUnit = -2, pan = false, pointer = null;
  let minimapImage = null, shape = null;
  if (!x.openbw_set_external_minimap || !x.openbw_classic_frame || !x.openbw_set_hud_cursor ||
      !x.openbw_set_edge_scroll_direction)
    throw new Error('Rebuild the browser engine for the classic desktop HUD.');
  const originalHud = $('hud');
  const radio = $('classic-radio'), movie = $('classic-movie'), portrait = $('classic-portrait-image');
  let drawRadio, player;
  const clipArt = ctx => {
    const pixels = ctx.getImageData(0, 0, art.width, art.height);
    const rows = opaqueRows(pixels.data, art.width, 0, art.height);
    const path = rows.flatMap((spans, row) => spans.map(([a, b]) => `M${a} ${row}H${b}V${row + 1}H${a}Z`)).join('');
    art.style.clipPath = `path("${path}")`;
  };
  const mobile = createTouchConsole(console, art, source, clipArt, options);
  wireInput.updateTouchConsole = mobile.update;

  const loadArt = () => {
    if (!artLoaded) {
      const pointer = x.openbw_classic_frame(race);
      artLoaded = true;
      if (pointer) {
        source.width = x.openbw_classic_frame_width();
        source.height = x.openbw_classic_frame_height();
        const image = sourceContext.createImageData(source.width, source.height);
        image.data.set(new Uint8Array(x.memory.buffer, pointer, image.data.length));
        shape = classicFrameShape(image.data, source.width, source.height);
        sourceContext.putImageData(image, 0, 0);
      } else {
        $('classic-art-status').textContent = 'Original console artwork was not found. The classic layout uses built-in styling.';
        globalThis.console.warn('Original race-console artwork was not found in the loaded game archives.');
      }
    }
  };
  const drawArt = metrics => {
    const key = `${innerWidth}:${metrics.height}`;
    if (key === lastArt) return;
    lastArt = key;
    art.width = innerWidth; art.height = metrics.height;
    const ctx = art.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    const layout = classicHudLayout(innerWidth, metrics);
    for (const [slot, id] of Object.entries({ map: 'classic-map-slot', menu: 'classic-menu', info: 'classic-info',
      portrait: 'classic-portrait', commands: 'classic-commands' })) {
      const bounds = layout[slot], style = $(id).style;
      style.left = `${bounds.x}px`; style.top = `${bounds.y}px`;
      style.width = `${bounds.width}px`; style.height = `${bounds.height}px`;
    }
    if (source.width) {
      for (const slice of layout.slices) ctx.drawImage(source, ...slice);
      clipArt(ctx);
    } else {
      ctx.fillStyle = '#111923';
      ctx.fillRect(0, 0, art.width, art.height);
      const left = 138 * metrics.scale, right = 232 * metrics.scale;
      art.style.clipPath = `polygon(0 0, ${left}px 0, ${left}px ${metrics.overlap}px, ${art.width - right}px ${metrics.overlap}px,
        ${art.width - right}px 0, 100% 0, 100% 100%, 0 100%)`;
    }
  };
  function resizeKeepingCenter() {
    const width = x.openbw_framebuffer_width(), height = x.openbw_view_height();
    wireInput.resize();
    x.openbw_pan(Math.round((width - x.openbw_framebuffer_width()) / 2),
      Math.round((height - x.openbw_view_height()) / 2));
  }
  let menuView = null;
  function menuChanged(open) {
    if (!touch || options.resolved.consoleVisibility === 'selected') return;
    // Expand downwards behind the menu. Only undo map-edge clamping, never
    // an intentional camera move made from the Controls page.
    const y = x.openbw_camera(1);
    wireInput.resize();
    if (open) {
      const edge = Math.max(0, x.openbw_map_h() * 32 - x.openbw_framebuffer_height());
      menuView = y > edge ? { y, edge } : null;
    } else {
      if (menuView && y === menuView.edge) x.openbw_pan(0, menuView.y - y);
      menuView = null;
    }
  }
  const apply = () => {
    const next = options.resolved.classic;
    const changed = next !== active || options.resolved.classicTouch !== touch;
    active = next;
    touch = options.resolved.classicTouch;
    const enabled = active || touch;
    if (changed) {
      menuView = null;
      if (pointer !== null && map.hasPointerCapture(pointer)) map.releasePointerCapture(pointer);
      pan = false; pointer = null;
      lastArt = lastTitle = '';
      mobile.reset();
      player?.reset();
      for (const id of ['classic-map-slot', 'classic-portrait']) $(id).removeAttribute('style');
      map.ariaLabel = touch ? 'Minimap: tap or drag to pan, tap to target an active order' : 'Minimap: click or drag to pan; right-click to command';
    }
    if (enabled) loadArt();
    const metrics = classicHudMetrics(options.preferences, innerHeight, shape?.opening);
    document.body.style.setProperty('--classic-overlap', `${metrics.overlap}px`);
    console.hidden = !enabled;
    $('touch-console-controls').hidden = !touch;
    console.classList.toggle('selection-only', touch && options.resolved.consoleVisibility === 'selected');
    if (changed) $('classic-page').textContent = '';
    if (touch) mobile.update();
    const layout = `${active}:${touch}:${innerWidth}:${innerHeight}:${active ? `${metrics.height}:${metrics.overlap}` : 0}:${touch ? document.body.style.getPropertyValue('--ct-reserve') : ''}:${document.body.classList.contains('console-overdraw')}`;
    const resized = layout !== lastLayout;
    lastLayout = layout;
    x.openbw_set_external_minimap(enabled ? 1 : 0);
    if (active) {
      if ($('card').parentElement !== $('classic-commands')) $('classic-commands').append($('card'));
      if ($('wires').parentElement !== $('classic-info')) $('classic-info').append($('wires'));
      if ($('status').parentElement !== $('classic-info')) $('classic-info').append($('status'));
      drawArt(metrics);
    } else {
      const parent = touch ? $('touch-console-controls') : originalHud;
      for (const id of ['status', 'wires', 'card']) if ($(id).parentElement !== parent) parent.append($(id));
      x.openbw_set_hud_cursor(0);
    }
    if (changed || (enabled && resized)) resizeKeepingCenter();
    wireInput.updateEdgeScrolling();
  };
  const position = (clientX, clientY) => {
    const bounds = map.getBoundingClientRect();
    return [(clientX - bounds.left - map.clientLeft) / (bounds.width - map.clientLeft * 2),
      (clientY - bounds.top - map.clientTop) / (bounds.height - map.clientTop * 2)];
  };
  const input = (phase, clientX, clientY, button = 0, shift = false, ctrl = false) => {
    if (phase === 'up') { pan = false; pointer = null; wireInput.updateEdgeScrolling(); return; }
    if (!active && !touch) return;
    if (phase === 'down' && ![0, 2].includes(button)) return;
    if (phase === 'move' && !pan) return;
    if (phase === 'down') pan = button === 0 && ![1, 4].includes(x.openbw_cursor());
    wireInput.updateEdgeScrolling();
    const [nx, ny] = position(clientX, clientY);
    x.openbw_key(shift || (touch && wireInput.modes.queue) ? 1 : 0, 0, 225);
    x.openbw_key(ctrl ? 1 : 0, 0, 224);
    if (button === 2 || [1, 4].includes(x.openbw_cursor())) x.openbw_render(performance.now());
    x.openbw_external_minimap_pointer(nx, ny, button === 2 ? 3 : 1);
    wireInput.restoreModifiers();
    x.openbw_render(performance.now());
  };
  map.addEventListener('pointerdown', event => {
    if (pointer !== null || ![0, 2].includes(event.button)) return;
    event.preventDefault();
    pointer = event.pointerId;
    map.setPointerCapture(pointer);
    input('down', event.clientX, event.clientY, event.button, event.shiftKey, event.ctrlKey || event.metaKey);
  });
  map.addEventListener('pointermove', event => {
    if (pointer === event.pointerId) input('move', event.clientX, event.clientY, 0, event.shiftKey, event.ctrlKey || event.metaKey);
  });
  for (const phase of ['pointerup', 'pointercancel', 'lostpointercapture'])
    map.addEventListener(phase, () => input('up'));
  map.addEventListener('contextmenu', event => event.preventDefault());
  wireInput.classicMinimapPointer = input;
  console.addEventListener('contextmenu', event => event.preventDefault());
  $('classic-menu').onclick = event => { event.stopPropagation(); $('settingsbtn').click(); };
  return {
    apply,
    menuChanged,
    visibilityChanged() { if (touch) resizeKeepingCenter(); },
    get active() { return active; },
    get commandSlots() { return touch ? mobile.commandSlots : 9; },
    get minimapPanning() { return pan; },
    render(localOrder) {
      if (!active && !touch) return;
      if (touch && (wireInput.menu?.isOpen || document.body.classList.contains('hud-hidden'))) return;
      const pointer = x.openbw_external_minimap();
      const width = x.openbw_external_minimap_width(), height = x.openbw_external_minimap_height();
      if (pointer && width && height) {
        if (!minimapImage || map.width !== width || map.height !== height) {
          map.width = width; map.height = height;
          minimapImage = context.createImageData(width, height);
        }
        minimapImage.data.set(new Uint8Array(x.memory.buffer, pointer, width * height * 4));
        context.putImageData(minimapImage, 0, 0);
        const size = touch ? mobile.mapSize : classicHudMetrics(options.preferences, innerHeight).minimap;
        map.style.width = `${size * width / Math.max(width, height)}px`;
        map.style.height = `${size * height / Math.max(width, height)}px`;
      }
      const heading = active ? $('card').querySelector('.card-heading')?.innerHTML || '' : '';
      const selectedName = $('wires').firstElementChild?.dataset.name || '';
      const titleKey = `${selectedName}\n${heading}`;
      if (active && titleKey !== lastTitle) {
        const content = document.createElement('template');
        content.innerHTML = heading;
        const title = content.content.querySelector('.title');
        if (title && selectedName) title.textContent = selectedName;
        const stats = [...content.content.querySelectorAll('.stat')];
        for (const stat of stats) {
          const [primary, ...extra] = stat.textContent.split(' \u00b7 ');
          stat.textContent = primary;
          for (const text of extra) {
            const detail = document.createElement('span');
            detail.className = 'stat';
            detail.textContent = text;
            content.content.append(detail);
          }
        }
        $('classic-unit-vitals').replaceChildren(...stats);
        $('classic-unit-details').replaceChildren(content.content);
        lastTitle = titleKey;
      }
      const count = $('wires').childElementCount;
      const selection = count > 1 ? 'group' : count || active ? 'single' : 'none';
      if (console.dataset.selection !== selection) console.dataset.selection = selection;
      const unit = touch && (!mobile.portrait || !count) ? -1 : x.openbw_selected_unit_type();
      const mode = touch ? options.resolved.touchPortrait : options.resolved.portraits;
      const id = $('wires').firstElementChild?.dataset.id;
      let playing = false;
      if (unit >= 0 && mode === 'archive') {
        player ??= createPlayer();
        const talking = speaking();
        playing = player.render(movie, unit, id, talking === null ? localOrder : 0, talking);
      } else {
        player?.reset();
      }
      const animated = unit >= 0 && mode === 'radio';
      if (movie.hidden === playing) movie.hidden = !playing;
      if (radio.hidden === animated) radio.hidden = !animated;
      if (playing || animated) {
        if (!portrait.hidden) portrait.hidden = true;
        lastUnit = -2;
        if (playing) return;
        drawRadio ??= createRadio(radio);
        drawRadio(unit, id, localOrder);
        return;
      }
      if (unit !== lastUnit) {
        lastUnit = unit;
        const url = unit >= 0 ? iconURL(unit) : '';
        portrait.hidden = !url;
        if (url) portrait.src = url;
      }
    },
  };
}
