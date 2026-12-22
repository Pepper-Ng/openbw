// Size the working areas first. The console trim adapts to them, not vice versa.
const gap = 4, minTrim = 20, minCell = 44;
const gridSize = (count, cell) => count * cell + (count - 1) * gap;

export function touchConsoleLayout(width, height, options, size, requestedMap, headroom, bottomInset = 0) {
  const extra = {low: -8, balanced: 0, large: 10}[options.consoleHeight];
  const room = Math.max(0, height - headroom);
  const rows = room >= gridSize(3, minCell) + minTrim ? 3 : 2;
  const map = Math.max(48, Math.min(requestedMap, Math.floor(width * .25), room - 18));
  const cell = Math.max(minCell, Math.min(size + extra, Math.floor((room - minTrim - gap * (rows - 1)) / rows),
    Math.floor((width - map - 142) / 3)));
  const commands = {width: gridSize(3, cell), height: gridSize(rows, cell)};
  const trim = Math.max(minTrim, Math.min(32, room - commands.height));
  const left = map + 16, right = commands.width + 16;
  const space = width - left - right;
  // The art reaches the bottom edge. Only the center row sits over the home indicator.
  const infoBottom = Math.max(5, bottomInset);
  const infoTrim = 12, heading = 20;
  const bridge = Math.max(infoBottom + infoTrim + heading + minCell,
    Math.min(118, Math.round(86 + extra + (size - 48) * .5)));
  const portraitWidth = options.touchPortrait !== 'hidden' && space >= 180
    ? Math.min(92, Math.round(bridge * .86), space - 112) : 0;
  const reflected = options.mirrored;
  const place = (x, w) => reflected ? width - x - w : x;
  return {
    width, height: Math.max(map + 18, bridge, commands.height + trim),
    map, cell, rows, trim, bridge, left, right, portraitWidth, reflected,
    minimap: {x: place(6, map), width: map, height: map},
    commands: {...commands, x: place(width - 7 - commands.width, commands.width)},
    info: {x: place(left + 5, space - portraitWidth - 10), width: space - portraitWidth - 10,
      bottom: infoBottom, height: bridge - infoTrim - infoBottom},
    portrait: {x: place(width - right - portraitWidth + 6, portraitWidth - 12),
      width: Math.max(0, portraitWidth - 12), height: Math.max(0, Math.round((portraitWidth - 12) * 56 / 60))},
  };
}

// Crop the desktop menu (the touch toolbar already has Settings). Keep the
// outer panels, portrait bezel and the transparent upper edge of the center.
export function drawTouchConsole(ctx, source, layout) {
  const {width, height, left, right, portraitWidth, bridge, commands, map, reflected, trim} = layout;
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
  slice(0, 329, 148, 0, left, map + 18);
  slice(148, 366, 42, left, left + 26, bridge);
  slice(190, 366, 178, left + 26, centerEnd - 26, bridge);
  slice(368, 366, 36, centerEnd - 26, centerEnd, bridge);
  if (portraitWidth) slice(404, 369, 88, centerEnd, width - right, bridge);
  if (source.width) {
    // The frame has three 46x40 sockets per row. Scale the sockets to the
    // touch pitch separately from the top lip, side rails and lower rim.
    const pitch = layout.cell + gap;
    const panelTop = height - commands.height - trim;
    const top = height - commands.height - 5 - gap / 2;
    const gridLeft = width - 7 - commands.width - gap / 2;
    const gridRight = gridLeft + 3 * pitch;
    const socketHeight = layout.rows * pitch;
    for (const [sx, sw, dx, dw] of [
      [492, 9, width - right, gridLeft - (width - right)],
      [501, 138, gridLeft, gridRight - gridLeft],
      [639, 1, gridRight, width - gridRight],
    ]) {
      ctx.drawImage(source, sx, 324, sw, 33, dx, panelTop, dw, top - panelTop);
      ctx.drawImage(source, sx, 357, sw, 40 * layout.rows, dx, top, dw, socketHeight);
      ctx.drawImage(source, sx, 477, sw, 3, dx, top + socketHeight, dw, 3);
    }
  } else slice(492, 324, 148, width - right, width, commands.height + trim);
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
    const toolbar = $('topbar').getBoundingClientRect(), resources = $('resources').getBoundingClientRect();
    const timer = $('mission-countdown').getBoundingClientRect();
    const top = Math.ceil(Math.max(toolbar.bottom, resources.bottom, timer.bottom) + 8);
    const panelTop = Math.ceil(Math.max(resources.bottom, timer.bottom, toolbar.right + 4 > bounds.right - 270 ? toolbar.bottom : 0) + 8);
    const summary = prefs.objectiveButton === 'right' ? 46 : 2;
    const board = $('mission-leaderboard');
    const boardHeight = board.hidden ? 0 : board.offsetHeight + 6;
    const onScreen = !$('mission-hud').hidden && prefs.objectives !== 'menu';
    const headroom = onScreen ? Math.max(top, panelTop + summary + boardHeight + 34) : top;
    const size = parseFloat(body.style.getPropertyValue('--action-size'));
    const bottomInset = parseFloat(getComputedStyle(root).paddingBottom);
    layout = touchConsoleLayout(width, Math.floor(bounds.bottom), prefs, size, options.minimapSize, headroom, bottomInset);
    const space = bounds.bottom - layout.height;
    body.style.setProperty('--objective-width', `${Math.ceil($('mission-hud').getBoundingClientRect().width)}px`);
    body.style.setProperty('--objective-top', `${panelTop}px`);
    body.style.setProperty('--objective-space', `${Math.max(0, space - panelTop - summary - boardHeight - 4)}px`);
    body.style.setProperty('--caption-space', `${Math.max(0, space - top - 4)}px`);
    body.style.setProperty('--ct-reserve', `${prefs.consoleVisibility === 'selected' ? 0 : layout.bridge - 10}px`);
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
