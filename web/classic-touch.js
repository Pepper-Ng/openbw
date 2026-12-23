// Size the working areas first. The console trim adapts to them, not vice versa.
const gap = 4, minTrim = 20, minCell = 44;
const gridSize = (count, cell) => count * cell + (count - 1) * gap;
export const classicMapSlot = {x: 6, y: 348, size: 128};

export function touchConsoleLayout(width, height, options, size, requestedMap, headroom,
  {left: insetLeft = 0, right: insetRight = 0, bottom: bottomInset = 0, angle = 0, count = 0,
    coveredLeft = 0, coveredRight = 0} = {}) {
  const reflected = options.mirrored;
  // Safari reports the same inset at both ends. Only the end that was the
  // top of the phone can have a notch; keep both guarded if rotation is unknown.
  const symmetric = insetLeft === insetRight;
  // Identify the side before subtracting any space already outside the HUD.
  const remainingLeft = Math.max(0, insetLeft - coveredLeft);
  const remainingRight = Math.max(0, insetRight - coveredRight);
  const leftGuard = symmetric && (angle === 270 || angle === -90) ? 0 : remainingLeft;
  const rightGuard = symmetric && angle === 90 ? 0 : remainingRight;
  const mapSide = reflected ? remainingRight : remainingLeft;
  const mapGuard = reflected ? rightGuard : leftGuard;
  const commandGuard = reflected ? leftGuard : rightGuard;
  const low = options.consoleHeight === 'low';
  const extra = {low: -8, balanced: 0, large: 10}[options.consoleHeight];
  const room = Math.max(0, height - headroom);
  const rows = room >= gridSize(3, minCell) + minTrim ? 3 : 2;
  const mapBottom = Math.max(5, Math.ceil(mapSide * .23));
  // Map scale changes the center bar width, never the outer anchor.
  const mapInset = options.gameInset === 'on' ? mapGuard : 0;
  const mapEdge = mapInset ? mapInset + 6 : Math.max(6, Math.ceil(mapSide * .4));
  const cornerRoom = Math.max(48, Math.floor(height * .31) - mapBottom);
  const mapLimit = mapGuard && options.minimap <= 100 ? cornerRoom : requestedMap;
  const map = Math.max(48, Math.min(requestedMap, mapLimit, Math.floor((width - mapGuard - commandGuard) * .25),
    room - mapBottom - 13));
  const left = mapEdge + map + 10;
  const minInfo = low ? 150 : 78;
  const commandRoom = width - left - commandGuard - 16 - 24 - minInfo;
  const cell = Math.max(minCell, Math.min(size + extra, Math.floor((room - minTrim - gap * (rows - 1)) / rows),
    Math.floor((commandRoom - 2 * gap) / 3)));
  const commands = {width: gridSize(3, cell), height: gridSize(rows, cell)};
  const trim = Math.max(minTrim, Math.min(32, room - commands.height));
  const right = commandGuard + commands.width + 16;
  const space = width - left - right;
  const infoBottom = Math.max(low ? 5 : 6, bottomInset);
  const infoTrim = low ? 12 : 26;
  const baseBridge = Math.max(infoBottom + infoTrim + (low ? 64 : 50),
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
  // Low keeps its original silhouette. Two rows can use the native 32px
  // wireframes, with the full column width still available for taps.
  const tileHeight = low ? Math.min(tile, Math.floor((baseBridge - infoTrim - infoBottom) / tileRows)) : tile;
  const summary = infoWidth - columns * tile;
  // Extra rows overlay the battlefield. Changing selection must not move the camera.
  const singleHeight = infoWidth < 150 ? 88 : 64;
  const infoHeight = count === 1 ? singleHeight : tileRows * tileHeight;
  const bridge = low ? baseBridge : Math.max(baseBridge, infoBottom + infoTrim + infoHeight);
  const place = (x, w) => reflected ? width - x - w : x;
  return {
    width, height: Math.max(map + mapBottom + 13, bridge, commands.height + trim),
    map, cell, rows, trim, bridge, baseBridge, left, right, portraitWidth, reflected,
    mapInset, commandGuard, infoTrim, tile, tileHeight, columns,
    summary: summary >= 48 ? Math.min(summary, 96) : 0,
    visibleGrid: columns > capacity ? capacity * tile : infoWidth,
    minimap: {x: place(mapEdge, map), bottom: mapBottom, width: map, height: map},
    commands: {...commands, x: place(width - commandGuard - 7 - commands.width, commands.width)},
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
    baseBridge, mapInset, commandGuard, infoTrim} = layout;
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
  const end = width - commandGuard;
  if (source.width) {
    // The native opening and the square touch target must share all four
    // edges. Resize the surrounding trim independently of the minimap.
    const slot = classicMapSlot;
    const mapLeft = reflected ? width - layout.minimap.x - map : layout.minimap.x;
    const mapTop = height - layout.minimap.bottom - map;
    const sx = [0, slot.x, slot.x + slot.size, 148];
    const sy = [329, slot.y, slot.y + slot.size, 480];
    const dx = [mapInset, mapLeft, mapLeft + map, left];
    const dy = [mapTop - 13, mapTop, mapTop + map, height];
    for (let row = 0; row < 3; ++row) {
      for (let col = 0; col < 3; ++col) {
        if (row === 1 && col === 1) continue;
        ctx.drawImage(source, sx[col], sy[row], sx[col + 1] - sx[col], sy[row + 1] - sy[row],
          dx[col], dy[row], dx[col + 1] - dx[col], dy[row + 1] - dy[row]);
      }
    }
    // Extend the same center seam as desktop. Preserve the details on either
    // side and scale the lip separately from the dark interior at row 392.
    const scale = Math.min(1, (centerEnd - left - 1) / 255);
    const start = left + Math.floor(172 * scale), stop = centerEnd - Math.floor(83 * scale);
    for (const [x, w, dx, dw] of [
      [148, 172, left, start - left],
      [320, 1, start, stop - start],
      [321, 83, stop, centerEnd - stop],
    ]) {
      if (!dw) continue;
      ctx.drawImage(source, x, 366, w, 26, dx, height - bridge, dw, infoTrim);
      ctx.drawImage(source, x, 392, w, 88, dx, height - bridge + infoTrim, dw, bridge - infoTrim);
    }
  } else {
    slice(0, 329, 148, mapInset, left, map + layout.minimap.bottom + 13);
    slice(148, 366, 256, left, centerEnd, bridge);
  }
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
      bottom: parseFloat(style.paddingBottom), count: $('wires').childElementCount,
      coveredLeft: bounds.left + parseFloat(style.getPropertyValue('--outside-left') || '0'),
      coveredRight: document.documentElement.clientWidth - bounds.right + parseFloat(style.getPropertyValue('--outside-right') || '0'),
      angle: Number(body.dataset.viewportAngle)};
    const toolbar = $('topbar').getBoundingClientRect(), resources = $('resources').getBoundingClientRect();
    const timer = $('mission-countdown').getBoundingClientRect();
    const top = Math.ceil(Math.max(toolbar.bottom, resources.bottom, timer.bottom) + 8);
    const panelTop = Math.ceil(Math.max(resources.bottom, timer.bottom,
      toolbar.right + 4 > bounds.right - Math.max(0, insets.right - insets.coveredRight) - 270 ? toolbar.bottom : 0) + 8);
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
    const reserve = prefs.consoleVisibility === 'selected' ? 0 : layout.baseBridge - 10;
    body.style.setProperty('--ct-reserve', `${reserve}px`);
    body.classList.toggle('console-overdraw', !!(layout.mapInset || layout.commandGuard) ||
      bounds.left > 0 || bounds.right < document.documentElement.clientWidth);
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
    set('map-bottom', layout.minimap.bottom);
    set('info-bottom', layout.info.bottom);
    set('tile', layout.tile);
    set('tile-height', layout.tileHeight);
    set('summary', layout.summary);
    set('grid-width', layout.visibleGrid);
    root.classList.toggle('has-group-summary', layout.summary > 0);
    root.classList.toggle('low-console', prefs.consoleHeight === 'low');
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
    reset() { lastKey = ''; layout = null; body.classList.remove('console-overdraw'); },
    get portrait() { return !!layout?.portraitWidth; },
    get commandSlots() { return (layout?.rows ?? 3) * 3; },
    get mapSize() { return layout?.map || 48; },
  };
}
