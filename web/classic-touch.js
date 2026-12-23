// Size the working areas first. The console trim adapts to them, not vice versa.
const gap = 4, minTrim = 20, minCell = 44;
const gridSize = (count, cell) => count * cell + (count - 1) * gap;

export function touchConsoleLayout(width, height, options, size, requestedMap, headroom,
  {left: insetLeft = 0, right: insetRight = 0, bottom: bottomInset = 0, count = 0} = {}) {
  const reflected = options.mirrored;
  const mapInset = reflected ? insetRight : insetLeft;
  const commandInset = reflected ? insetLeft : insetRight;
  const usable = width - mapInset - commandInset;
  const extra = {low: -8, balanced: 0, large: 10}[options.consoleHeight];
  const room = Math.max(0, height - headroom);
  const rows = room >= gridSize(3, minCell) + minTrim ? 3 : 2;
  const map = Math.max(48, Math.min(requestedMap, Math.floor(usable * .25), room - 18));
  const cell = Math.max(minCell, Math.min(size + extra, Math.floor((room - minTrim - gap * (rows - 1)) / rows),
    Math.floor((usable - map - 142) / 3)));
  const commands = {width: gridSize(3, cell), height: gridSize(rows, cell)};
  const trim = Math.max(minTrim, Math.min(32, room - commands.height));
  const left = mapInset + map + 16, right = commandInset + commands.width + 16;
  const space = width - left - right;
  // The dark interior of all three frames starts below source row 391.
  const infoBottom = Math.max(6, bottomInset);
  const infoTrim = 392 - 366;
  const baseBridge = Math.max(infoBottom + infoTrim + 50,
    Math.min(118, Math.round(86 + extra + (size - 48) * .5)));
  let portraitWidth = options.touchPortrait !== 'hidden' && space >= 180
    ? Math.min(92, Math.round(baseBridge * .86), space - 124) : 0;
  // Fit the entire selection before spending space on a portrait. A smaller
  // TV is useful only if its bezel still leaves at least 44px for the image.
  const infoRoom = space - 24;
  const portraitRoom = infoRoom - (count === 1 ? 150 : Math.ceil(count / 2) * minCell);
  if (portraitRoom < portraitWidth) {
    portraitWidth = portraitRoom >= 56 ? portraitRoom : 0;
  }
  const infoWidth = infoRoom - portraitWidth;
  const capacity = Math.max(1, Math.floor(infoWidth / minCell));
  const columns = Math.max(1, Math.ceil(count / 2), Math.min(count, 6, capacity));
  const tileRows = count > columns ? 2 : 1;
  const tile = Math.max(minCell, Math.min(Math.round(minCell * Number(options.selectionScale) / 100),
    Math.floor(infoWidth / columns), Math.floor((room - infoTrim - infoBottom) / tileRows)));
  const summary = infoWidth - columns * tile;
  // Extra rows overlay the battlefield. Changing selection must not move the camera.
  const singleHeight = infoWidth < 150 ? 88 : 64;
  const infoHeight = count === 1 ? singleHeight : tileRows * tile;
  const bridge = Math.max(baseBridge, infoBottom + infoTrim + infoHeight);
  const place = (x, w) => reflected ? width - x - w : x;
  return {
    width, height: Math.max(map + 18, bridge, commands.height + trim),
    map, cell, rows, trim, bridge, baseBridge, left, right, portraitWidth, reflected,
    mapInset, commandInset, infoTrim, tile, columns,
    summary: summary >= 48 ? Math.min(summary, 96) : 0,
    visibleGrid: columns > capacity ? capacity * tile : infoWidth,
    minimap: {x: place(mapInset + 6, map), width: map, height: map},
    commands: {...commands, x: place(width - commandInset - 7 - commands.width, commands.width)},
    info: {x: place(left + 12, infoWidth), width: infoWidth,
      bottom: infoBottom, height: bridge - infoTrim - infoBottom},
    portrait: {x: place(width - right - portraitWidth + 6, portraitWidth - 12),
      width: Math.max(0, portraitWidth - 12), height: Math.max(0, Math.round((portraitWidth - 12) * 56 / 60))},
  };
}

// Crop the desktop menu (the touch toolbar already has Settings). Keep the
// outer panels, portrait bezel and the transparent upper edge of the center.
export function drawTouchConsole(ctx, source, layout) {
  const {width, height, left, right, portraitWidth, bridge, commands, map, reflected, trim,
    baseBridge, mapInset, commandInset, infoTrim} = layout;
  ctx.imageSmoothingEnabled = false;
  ctx.save();
  if (reflected) { ctx.translate(width, 0); ctx.scale(-1, 1); }
  const slice = (x, y, w, start, end, h) => {
    if (source.width) ctx.drawImage(source, x, y, w, 480 - y, start, height - h, end - start, h);
    else {
      ctx.fillStyle = '#233542';
      ctx.fillRect(start, height - h, end - start, h);
    }
  };
  const centerEnd = width - right - portraitWidth;
  const end = width - commandInset;
  // Mirror narrow strips of the race's side rail under the cutouts, rather
  // than stretching the controls or scaling a single rail to the notch width.
  const rail = (start, span, h) => {
    if (!span) return;
    const pieces = Math.max(1, Math.round(span / 14));
    ctx.save();
    ctx.translate(start, 0);
    for (let i = 0; i < pieces; ++i) {
      const step = Math.round((i + 1) * span / pieces) - Math.round(i * span / pieces);
      ctx.save();
      if (i % 2) { ctx.translate(step, 0); ctx.scale(-1, 1); }
      slice(134, 329, 14, 0, step, h);
      ctx.restore();
      ctx.translate(step, 0);
    }
    ctx.restore();
    ctx.fillStyle = '#03071170';
    ctx.fillRect(start, height - h, span, h);
  };
  rail(0, mapInset, map + 18);
  rail(end, commandInset, commands.height + trim);
  slice(0, 329, 148, mapInset, left, map + 18);
  if (source.width) {
    // Keep the top lip at native height and stretch only the dark interior.
    for (const [x, w, dx, dw] of [
      [148, 42, left, 26],
      [190, 178, left + 26, centerEnd - left - 52],
      [368, 36, centerEnd - 26, 26],
    ]) {
      ctx.drawImage(source, x, 366, w, infoTrim, dx, height - bridge, dw, infoTrim);
      ctx.drawImage(source, x, 392, w, 88, dx, height - bridge + infoTrim, dw, bridge - infoTrim);
    }
  } else slice(148, 366, 256, left, centerEnd, bridge);
  if (portraitWidth) slice(404, 369, 88, centerEnd, width - right, baseBridge);
  if (source.width) {
    // The frame has three 46x40 sockets per row. Scale the sockets to the
    // touch pitch separately from the top lip, side rails and lower rim.
    const pitch = layout.cell + gap;
    const panelTop = height - commands.height - trim;
    const top = height - commands.height - 5 - gap / 2;
    const gridLeft = end - 7 - commands.width - gap / 2;
    const gridRight = gridLeft + 3 * pitch;
    const socketHeight = layout.rows * pitch;
    for (const [sx, sw, dx, dw] of [
      [492, 9, width - right, gridLeft - (width - right)],
      [501, 138, gridLeft, gridRight - gridLeft],
      [639, 1, gridRight, end - gridRight],
    ]) {
      ctx.drawImage(source, sx, 324, sw, 33, dx, panelTop, dw, top - panelTop);
      ctx.drawImage(source, sx, 357, sw, 40 * layout.rows, dx, top, dw, socketHeight);
      ctx.drawImage(source, sx, 477, sw, 3, dx, top + socketHeight, dw, 3);
    }
  } else slice(492, 324, 148, width - right, end, commands.height + trim);
  ctx.restore();
}

export function createTouchConsole(root, art, source, clip, options) {
  let layout, lastKey = '';
  const body = document.body;
  const $ = id => document.getElementById(id);
  const set = (key, value) => root.style.setProperty(`--ct-${key}`, `${value}px`);
  function update() {
    const prefs = options.resolved;
    const bounds = root.getBoundingClientRect();
    const width = Math.floor(bounds.width);
    if (!width) return;
    const style = getComputedStyle(root);
    const insets = {left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight),
      bottom: parseFloat(style.paddingBottom), count: $('wires').childElementCount};
    const toolbar = $('topbar').getBoundingClientRect(), resources = $('resources').getBoundingClientRect();
    const timer = $('mission-countdown').getBoundingClientRect();
    const top = Math.ceil(Math.max(toolbar.bottom, resources.bottom, timer.bottom) + 8);
    const panelTop = Math.ceil(Math.max(resources.bottom, timer.bottom, toolbar.right + 4 > bounds.right - insets.right - 270 ? toolbar.bottom : 0) + 8);
    const summary = prefs.objectiveButton === 'right' ? 46 : 2;
    const board = $('mission-leaderboard');
    const boardHeight = board.hidden ? 0 : board.offsetHeight + 6;
    const onScreen = !$('mission-hud').hidden && prefs.objectives !== 'menu';
    const headroom = onScreen ? Math.max(top, panelTop + summary + boardHeight + 34) : top;
    const size = parseFloat(body.style.getPropertyValue('--action-size'));
    layout = touchConsoleLayout(width, Math.floor(bounds.bottom), prefs, size, options.minimapSize, headroom, insets);
    const space = bounds.bottom - layout.height;
    body.style.setProperty('--objective-width', `${Math.ceil($('mission-hud').getBoundingClientRect().width)}px`);
    body.style.setProperty('--objective-top', `${panelTop}px`);
    body.style.setProperty('--objective-space', `${Math.max(0, space - panelTop - summary - boardHeight - 4)}px`);
    body.style.setProperty('--caption-space', `${Math.max(0, space - top - 4)}px`);
    body.style.setProperty('--ct-reserve', `${prefs.consoleVisibility === 'selected' ? 0 : layout.baseBridge - 10}px`);
    const key = JSON.stringify(layout);
    if (key === lastKey) return;
    lastKey = key;
    art.width = width;
    art.height = layout.height;
    const ctx = art.getContext('2d', {willReadFrequently: true});
    drawTouchConsole(ctx, source, layout);
    clip(ctx);
    set('height', layout.height);
    set('cell', layout.cell);
    set('map', layout.map);
    set('info-bottom', layout.info.bottom);
    set('tile', layout.tile);
    set('summary', layout.summary);
    set('grid-width', layout.visibleGrid);
    root.classList.toggle('has-group-summary', layout.summary > 0);
    root.classList.toggle('has-queue-title', layout.info.width >= 210);
    root.style.setProperty('--ct-columns', layout.columns);
    for (const [slot, box] of Object.entries({map:layout.minimap, info:layout.info,
      portrait:layout.portrait, commands:layout.commands})) {
      set(`${slot}-left`, box.x);
      if (slot !== 'map') set(`${slot}-width`, box.width);
      if (slot !== 'map') set(`${slot}-height`, box.height);
    }
    root.classList.toggle('no-portrait', !layout.portraitWidth);
    set('gap', gap);
    root.style.setProperty('--ct-rows', layout.rows);
  }
  return {
    update,
    reset() { lastKey = ''; layout = null; },
    get portrait() { return !!layout?.portraitWidth; },
    get commandSlots() { return (layout?.rows ?? 3) * 3; },
    get mapSize() { return layout?.map || 48; },
  };
}
