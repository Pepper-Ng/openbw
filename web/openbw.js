// web/openbw.js — browser host for the OpenBW sandbox wasm module.
//
// Responsibilities:
//   * fetch the 3 game MPQs from the Internet Archive on first run and cache
//     them in IndexedDB (so no copyrighted bytes are ever hosted by the site);
//   * provide a minimal WASI shim + the env file bridge the wasm imports;
//   * step the sim on a fixed timer and render on requestAnimationFrame,
//     blitting the framebuffer to a <canvas>; forward input to the wasm exports.

// Build id — CI replaces the placeholder with the commit SHA for cache-busting.
const BUILD = '__BUILD__';
let campaignSaveModule;
const campaignSaves = () => campaignSaveModule ||= import('./campaign-saves.js?v=' + (DEV ? Date.now() : BUILD));

// Any build whose SHA wasn't stamped in by CI is a local/dev build. CI's stamp is a
// GLOBAL sed of the placeholder, which also rewrites comparisons that spell it out —
// so test for the placeholder's underscores instead of matching it literally.
const DEV = BUILD.startsWith('__') || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
const { createInterfaceOptions, createGameMenu, shortcuts } = await import('./ui-options.js?v=' + (DEV ? Date.now() : BUILD));
const { renderIcons, setIcon, createMouseCapture, createHudTips, observeTouchViewport } = await import('./ui-runtime.js?v=' + (DEV ? Date.now() : BUILD));
const { createLoadingPanel } = await import('./loading.js?v=' + (DEV ? Date.now() : BUILD));
const campaignUI = await import('./campaign-presentation.js?v=' + (DEV ? Date.now() : BUILD));
const { createPlayTools } = await import('./play-tools.js?v=' + (DEV ? Date.now() : BUILD));
const { setupLibrary, setupLobbyChat } = await import('./setup-tools.js?v=' + (DEV ? Date.now() : BUILD));
const { setupTouch, touchMessage, createTouchModes, resolveTouchAction } = await import('./touch.js?v=' + (DEV ? Date.now() : BUILD));
const { createPortraitPlayer } = await import('./portraits.js?v=' + (DEV ? Date.now() : BUILD));
const { compactCommandsEnabled, createCompactCommands, createObjectiveUpdates, unitStatsMarkup } = await import('./gameplay-ui.js?v=' + (DEV ? Date.now() : BUILD));
const { classicCommandPage, classicEdgeScrollDirection, createClassicHud } = await import('./classic-hud.js?v=' + (DEV ? Date.now() : BUILD));
const { campaignVariants, resolveCampaignMission } = await import('./campaign-variants.js?v=' + (DEV ? Date.now() : BUILD));

// Dev builds swap the favicon to the classic SC icon (prod keeps BW.ICO from the
// index.html link) so dev tabs are recognizable at a glance. Fetched straight from
// the Internet Archive, like the MPQs — no Blizzard material in the repo.
if (DEV) {
  const icon = document.querySelector('link[rel="icon"]');
  if (icon) icon.href = 'https://archive.org/download/starcraft_202012/STARCRAFT.ISO/SC.ICO';
}

// BOT_LOG (?debug or ?botlog) mirrors a bot's own log output (e.g. McRave's per-frame
// profiler) into the console.
const BOT_LOG = /(\?|&)(debug|botlog)\b/.test(location.search);

// Archive index mapping must match web/wasm_main.cpp's js_file_reader:
//   0 StarDat  1 BrooDat  2 Patch_rt  3 map
const ARCHIVE_BASE =
  'https://archive.org/download/sc-classic-installer_202311/' +
  'StarCraft%20Portable.zip/Starcraft%20Brood%20War%2F';
const MPQS = [
  { key: 'stardat',  local: './data/STARDAT.MPQ',  url: ARCHIVE_BASE + 'STARDAT.MPQ',  size: 66184491 },
  { key: 'broodat',  local: './data/BROODAT.MPQ',  url: ARCHIVE_BASE + 'BROODAT.MPQ',  size: 23519727 },
  { key: 'patch_rt', local: './data/patch_rt.mpq', url: ARCHIVE_BASE + 'patch_rt.mpq', size: 636958   },
];
// The melee map: a CC BY 4.0 map committed under web/maps/ and deployed with the
// site (see web/maps/ATTRIBUTION.md). MAP_REMOTE is an optional fallback, used only
// if a build ever ships without the map file.
// Map metadata for the lobby (needed before the map parses; cross-checked at load). `file`
// is fetched directly, so it can be a local path or a CORS URL — the pro/classic maps stream
// from the bwmapdb GitHub repo, so only CC-licensed Weave is bundled. Weave is the default:
// it renders cleanly, whereas OpenBW leaves black gaps on some maps.
const BWDB = 'https://raw.githubusercontent.com/Lucifirius/bwmapdb/master/F0%20-%20Melee/';
const MAPS = [
  { name: 'Weave',            file: './maps/Weave_v1.scx',                          starts: 4, w: 64,  h: 64,  tileset: 'Desert'   },
  { name: 'Lost Temple',      file: BWDB + '(4)Lost%20Temple.scm',                  starts: 4, w: 128, h: 128, tileset: 'Jungle'   },
  { name: 'Python',           file: BWDB + '~Pro/(4)Python1.3.scx',                 starts: 4, w: 128, h: 128, tileset: 'Jungle'   },
  { name: 'Luna',             file: BWDB + '~Pro/(4)Luna%20The%20Final%20PGT.scx',  starts: 4, w: 128, h: 128, tileset: 'Twilight' },
  { name: 'Nostalgia',        file: BWDB + '~Pro/(4)Nostalgia.scm',                 starts: 4, w: 128, h: 128, tileset: 'Badlands' },
  { name: 'Neo Lost Temple',  file: BWDB + '~Pro/(4)Neo%20Lost%20Temple.scx',       starts: 4, w: 128, h: 128, tileset: 'Jungle'   },
  { name: 'Longinus',         file: BWDB + '~Pro/(4)Longinus.scx',                  starts: 3, w: 128, h: 128, tileset: 'Jungle'   },
  { name: 'The Hunters',      file: BWDB + '(8)The%20Hunters.scm',                  starts: 8, w: 128, h: 128, tileset: 'Jungle'   },
  { name: 'Big Game Hunters', file: BWDB + '(8)Big%20Game%20Hunters.scm',           starts: 8, w: 128, h: 128, tileset: 'Jungle'   },
  { name: 'Blood Bath',       file: BWDB + '(4)Blood%20Bath.scm',                   starts: 4, w: 64,  h: 64,  tileset: 'Space'    },
];
const TILESETS = ['Badlands', 'Space', 'Installation', 'Ashworld', 'Jungle', 'Desert', 'Ice', 'Twilight'];
// Pick `n` distinct start slots at random.
function pickStartSlots(n, starts) {
  if (!Number.isInteger(n) || !Number.isInteger(starts) || n < 1 || starts > 8 || n > starts) throw new Error('The map has no room for that many players.');
  const pool = [...Array(starts).keys()];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}
const MAP_LOCAL = MAPS[0].file;
const MAP_REMOTE = '';

// Fetched map bytes, kept so the lobby can hash a map without re-downloading it.
const mapCache = new Map();
let mapProbesStarted = false;
async function fetchMap(file, onProgress = null, signal = null) {
  if (mapCache.has(file)) { onProgress?.(1); return mapCache.get(file); }
  const bytes = new Uint8Array(await fetchWithProgress(file, 0, onProgress || (() => {}), signal));
  mapCache.set(file, bytes);
  return bytes;
}
// Peers must run byte-identical terrain or their sims diverge immediately, so the map is
// hash-verified rather than trusted by filename.
// A quick non-cryptographic hash (cyrb53) of the map bytes — enough to catch peers loading
// different terrain, and pure JS so it works on any origin. crypto.subtle would need a
// secure context (https or localhost), which broke multiplayer over a plain-http LAN IP.
function cyrb53(bytes) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i], 2654435761);
    h2 = Math.imul(h2 ^ bytes[i], 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
async function mapHash(file) {
  return cyrb53(await fetchMap(file));
}

const $ = (id) => document.getElementById(id);
const chromePage = document.documentElement.dataset.chromePage;
const interfaceOptions = createInterfaceOptions();
observeTouchViewport(() => {
  interfaceOptions.refreshHUD();
  wireInput.updateMinimap?.();
});
const shortcutHint = id => {
  const { bindings } = interfaceOptions.preferences.hotkeys;
  const chord = Object.hasOwn(bindings, id) ? bindings[id] : shortcuts.GLOBAL_SHORTCUTS.find(entry => entry.id === id)?.key;
  return chord ? shortcuts.formatChord(chord) : '';
};
const loading = createLoadingPanel($);
const { setBar } = loading;
const setMsg = (m) => { $('msg').textContent = m; };

// ---------------------------------------------------------------------------
// IndexedDB cache for the MPQs
// ---------------------------------------------------------------------------
function idbOpen() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('openbw', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('assets');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function idbGet(db, key) {
  return new Promise((res, rej) => {
    const r = db.transaction('assets').objectStore('assets').get(key);
    r.onsuccess = () => res(r.result || null);
    r.onerror = () => rej(r.error);
  });
}
function idbPut(db, key, val) {
  return new Promise((res, rej) => {
    const tx = db.transaction('assets', 'readwrite');
    tx.objectStore('assets').put(val, key);
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

async function fetchWithProgress(url, expected, onProgress, signal) {
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new Error(`fetch ${url}: HTTP ${resp.status}`);
  const total = +resp.headers.get('content-length') || expected || 0;
  const reader = resp.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (expected && got > expected) { await reader.cancel(); throw new Error('Download exceeds expected size.'); }
    if (total) onProgress(got / total);
  }
  if (expected && got !== expected) throw new Error('Download size did not match the expected file.');
  onProgress(1);
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  return buf.buffer;
}

// Returns [stardat, broodat, patch_rt, map] as Uint8Arrays.
async function missionDigest(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('Mission verification requires HTTPS or localhost.');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('');
}

async function loadMissionPack(manifest, db, signal) {
  const key = `campaign:${manifest.id}:${manifest.contentVersion}:${manifest.pack.sha256}`;
  const valid = async bytes => bytes && bytes.byteLength === manifest.pack.bytes && await missionDigest(bytes) === manifest.pack.sha256;
  let bytes = db ? await idbGet(db, key).catch(() => null) : null;
  if (!await valid(bytes)) {
    setMsg(`Downloading ${manifest.title} (${(manifest.pack.bytes / 1048576).toFixed(2)} MB)...`);
    bytes = await fetchWithProgress(manifest.pack.url, manifest.pack.bytes, setBar, signal);
    if (!await valid(bytes)) throw new Error('Mission pack failed its size or SHA-256 check.');
    if (db) await idbPut(db, key, bytes).catch(error => console.warn('[campaign] pack cache unavailable', error));
  }
  return new Uint8Array(bytes);
}

async function loadAssets(mapFile = MAP_LOCAL, mission = null, signal, onProgress = null) {
  const db = await idbOpen().catch(error => { console.warn('[assets] cache unavailable', error); return null; });
  const out = new Array(MPQS.length);

  // Fetch the three MPQs concurrently. archive.org throttles per-connection, so
  // three parallel downloads pull far more aggregate bandwidth than the old
  // serial loop, and IndexedDB writes are independent so there's no contention.
  // Show measured progress per stage; engine initialization has no byte count.
  const totalBytes = MPQS.reduce((s, m) => s + m.size, 0);
  const got = new Array(MPQS.length).fill(0);
  const renderBar = () => {
    const fraction = Math.min(1, got.reduce((a, b) => a + b, 0) / totalBytes);
    if (onProgress) onProgress('Game files', fraction);
    else setBar(fraction);
  };
  if (onProgress) onProgress('Game files', 0);
  else loading.stage(0, `Loading game files (${(totalBytes / 1e6) | 0} MB)…`, 0);

  await Promise.all(MPQS.map(async ({ key, local, url, size }, i) => {
    let buf = db ? await idbGet(db, key).catch(() => null) : null;
    if (buf && buf.byteLength !== size) buf = null;
    if (!buf) {
      // Same-origin local mirror is a dev convenience; production hosts no game
      // files, so this 404s and the archive.org URL is used.
      let mirror = null;
      try { mirror = await fetchWithProgress(local, size, fraction => { got[i] = fraction * size; renderBar(); }, signal); } catch (error) { if (signal?.aborted) throw error; }
      if (!mirror && DEV) throw new Error('Missing local game data: ' + local);
      buf = mirror || await fetchWithProgress(url, size, (frac) => { got[i] = frac * size; renderBar(); }, signal);
      if (db) await idbPut(db, key, buf).catch(error => console.warn('[assets] cache write unavailable', error));
    }
    got[i] = size; renderBar();
    out[i] = new Uint8Array(buf);
  })).catch(error => { db?.close(); throw error; });

  if (onProgress) onProgress('Map', 0);
  else loading.stage(1, mission ? `Loading ${mission.title}…` : 'Loading map…');
  if (mission) {
    out.push(await loadMissionPack(mission, db, signal));
    if (db) db.close();
    setBar(1);
    return out;
  }
  // fetchMap memoises, so a map the lobby already hashed isn't downloaded twice.
  let mapBytes = null;
  try { mapBytes = await fetchMap(mapFile, onProgress ? fraction => onProgress('Map', fraction) : setBar, signal); }
  catch (error) {
    if (signal?.aborted || !MAP_REMOTE) { db?.close(); throw error; }
    console.warn('Map unavailable; trying configured fallback', error);
  }
  if (!mapBytes && MAP_REMOTE) mapBytes = new Uint8Array(await (await fetch(MAP_REMOTE)).arrayBuffer());
  if (!mapBytes) { db?.close(); throw new Error('No map available — set MAP_REMOTE to a hosted .scx URL.'); }
  out.push(mapBytes);
  if (db) db.close();
  if (onProgress) onProgress('Map', 1);
  else setBar(1);
  return out;
}

// ---------------------------------------------------------------------------
// WASI shim (only what wasm_main/backend actually import)
// ---------------------------------------------------------------------------
function makeWasi(getMemory) {
  const OK = 0, EBADF = 8;
  const dv = () => new DataView(getMemory().buffer);
  const dec = new TextDecoder();
  return {
    clock_time_get(id, precision, out) {
      const ns = BigInt(Math.round(performance.now() * 1e6));
      dv().setBigUint64(out, ns, true);
      return OK;
    },
    fd_write(fd, iovs, iovs_len, nwritten) {
      const view = dv();
      let total = 0, s = '';
      for (let i = 0; i < iovs_len; i++) {
        const p = iovs + i * 8;
        const off = view.getUint32(p, true), len = view.getUint32(p + 4, true);
        s += dec.decode(new Uint8Array(getMemory().buffer, off, len));
        total += len;
      }
      view.setUint32(nwritten, total, true);
      if (s) (fd === 2 ? console.error : console.log)('[wasm] ' + s.replace(/\n$/, ''));
      return OK;
    },
    fd_fdstat_get(fd, out) {
      const view = dv();
      view.setUint8(out, 2);          // filetype = character device (stdout/stderr)
      view.setUint16(out + 2, 0, true);
      view.setBigUint64(out + 8, 0n, true);
      view.setBigUint64(out + 16, 0n, true);
      return OK;
    },
    fd_fdstat_set_flags: () => OK,
    fd_close: () => OK,
    fd_seek: () => EBADF,
    fd_read: () => EBADF,
    path_open: () => EBADF,
    fd_prestat_get: () => EBADF,      // no preopens
    fd_prestat_dir_name: () => EBADF,
    proc_exit(code) { throw new Error('wasm proc_exit(' + code + ')'); },
    // The bot module (BWAPI server + ZZZKBot) pulls in a bit more of libc than the
    // clean build: it reads env vars (none set -> defaults), touches the filesystem
    // (there is none -> fails cleanly), and uses random_get. None affect the sim.
    environ_sizes_get(count_out, size_out) {
      const view = dv(); view.setUint32(count_out, 0, true); view.setUint32(size_out, 0, true); return OK;
    },
    environ_get: () => OK,            // empty environment
    random_get(buf, len) {
      crypto.getRandomValues(new Uint8Array(getMemory().buffer, buf, len)); return OK;
    },
    poll_oneoff(subs, events, n, nevents_out) { dv().setUint32(nevents_out, 0, true); return OK; },
    path_unlink_file: () => EBADF,
    path_remove_directory: () => EBADF,
    path_rename: () => EBADF,
  };
}

// ---------------------------------------------------------------------------
// Input mapping (browser -> SDL-style codes the engine expects)
// ---------------------------------------------------------------------------
const SCANCODE = {
  Escape: 41, Tab: 43, Space: 44,
  ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
  ControlLeft: 224, ShiftLeft: 225, ControlRight: 228, ShiftRight: 229,
};

// View zoom: the engine renders at window/zoom and CSS upscales the canvas
// (image-rendering: pixelated). 1x = native resolution, the default and minimum;
// zooming in gives bigger, chunkier OG-style pixels. Pinch / Ctrl+wheel adjusts it.
let zoom = 1;
const coarsePointer = () => window.matchMedia('(pointer: coarse)').matches;
const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
const viewportSize = () => {
  if (!coarsePointer() && !interfaceOptions.resolved.classic) return [window.innerWidth, window.innerHeight];
  const rectangle = $('screen').getBoundingClientRect();
  return [rectangle.width, rectangle.height];
};
const zoomMax = () => {
  const [minimumWidth, minimumHeight] = coarsePointer() ? [320, 240] : [640, 480];
  const [width, height] = viewportSize();
  return Math.max(1, Math.min(coarsePointer() ? 3 : Infinity,
    width / minimumWidth, height / minimumHeight));
};
try { zoom = Math.min(zoomMax(), Math.max(1, parseFloat(localStorage.getItem('openbw-zoom')) || 1)); } catch {}
const minimumZoom = () => {
  const maximum = Number(interfaceOptions.resolved.resolution);
  return maximum ? Math.max(1, Math.min(zoomMax(), viewportSize()[1] / maximum)) : 1;
};
const viewZoom = () => Math.max(zoom, minimumZoom());
const winSize = () => {
  const [width, height] = viewportSize();
  const scale = viewZoom();
  return [Math.max(320, (width / scale) | 0), Math.max(240, (height / scale) | 0)];
};

function wireInput(canvas, x) {
  if (!x.openbw_set_edge_scroll_direction) throw new Error('Rebuild the browser engine for window-edge scrolling.');
  const touchMedia = window.matchMedia('(pointer: coarse)');
  const mouseMedia = window.matchMedia('(any-pointer: fine) and (any-hover: hover)');
  let touchControls;
  const useTouchControls = (touch) => {
    const preference = interfaceOptions.preferences.input;
    if (preference !== 'auto') touch = preference === 'touch';
    if (touchControls === touch) return;
    touchControls = touch;
    if (!touch) wireInput.modes?.reset();
    wireInput.touch = touch;
    x.openbw_set_touch_controls?.(touch ? 1 : 0);
  };
  const syncTouchControls = () => useTouchControls(touchMedia.matches && !mouseMedia.matches);
  wireInput.syncTouchControls = syncTouchControls;
  syncTouchControls();
  touchMedia.addEventListener('change', syncTouchControls);
  mouseMedia.addEventListener('change', syncTouchControls);
  window.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') useTouchControls(false);
    else if (event.pointerType === 'touch' || event.pointerType === 'pen') useTouchControls(true);
  }, {capture: true, passive: true});
  window.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse') useTouchControls(false);
  }, {passive: true});
  const xy = (e) => {
    const r = canvas.getBoundingClientRect();
    return [Math.round((e.clientX - r.left) * canvas.width / r.width),
            Math.round((e.clientY - r.top) * canvas.height / r.height)];
  };
  const sdlButton = (b) => (b === 0 ? 1 : b === 1 ? 2 : b === 2 ? 3 : 0);

  // Pointer lock (opt-in, ⚙ settings): the mouse is captured by the window and drives a
  // virtual cursor instead — it can't slip out of the window, so edge-scroll always
  // works, like the original's fullscreen. The engine draws the BW cursor at the
  // virtual position (the OS cursor is hidden under lock anyway). Esc releases the lock
  // (browser-reserved); clicking re-engages it. The Alt-Esc setting still cancels.
  let vx = 0, vy = 0;   // virtual cursor, canvas coords; seeded from the real mouse
  const capture = createMouseCapture(canvas, $('opt-mouselock'), fullscreenElement,
    () => coarsePointer() || interfaceOptions.open || wireInput.menu?.isOpen ||
      document.activeElement === $('chatinput') || !$('mission-briefing').hidden || document.hidden);
  wireInput.capture = capture;
  const { locked } = capture;
  const tips = wireInput.tips = createHudTips(document.body, () => Number(interfaceOptions.resolved.tooltipDelay));
  wireInput.cursorPos = () => [vx | 0, vy | 0];   // for the native cursor overlay

  // Reflect a mouse event's modifier flags into the engine's key-state, which is
  // authoritative at click time. On macOS this lets Cmd (meta) stand in for Ctrl
  // for select-all-of-type — there Ctrl+click is hijacked by the OS as a right-click.
  const syncMods = (e) => {
    x.openbw_key(e.ctrlKey || e.metaKey ? 1 : 0, 0, 224);   // virtual Ctrl
    x.openbw_key(e.shiftKey ? 1 : 0, 0, 225);               // virtual Shift
  };

  // Under lock, coordinates come from the virtual cursor; otherwise from the event.
  const pos = (e) => {
    if (locked()) return [vx | 0, vy | 0];
    const p = xy(e);
    vx = p[0]; vy = p[1];   // keep the virtual cursor seeded for a seamless lock engage
    return p;
  };
  // Under lock every mouse event lands on the canvas, so DOM UI (top-left icons,
  // command card, wireframes, menus) would be unreachable and the engine would eat
  // clicks meant for it. Hit-test the virtual cursor: if it sits over a DOM element,
  // route the click there instead of into the game.
  const domUnderCursor = () => {
    if (!locked()) return null;
    const r = canvas.getBoundingClientRect();
    let el = document.elementFromPoint(r.left + vx * r.width / canvas.width,
                                       r.top + vy * r.height / canvas.height);
    if (!el || el === canvas) return null;
    el = el.closest('button, a, input, select, label, summary') || el;
    while (el && !(el instanceof HTMLElement)) el = el.parentElement;
    return el;
  };
  const virtualClient = () => {
    const r = canvas.getBoundingClientRect();
    return [r.left + vx * r.width / canvas.width, r.top + vy * r.height / canvas.height];
  };
  const hudPresses = new Map();
  const cancelHudPresses = () => {
    if (hudPresses.get(0)?.id === 'classic-minimap') wireInput.classicMinimapPointer?.('up');
    hudPresses.clear();
  };
  let virtualHover = null;
  const setVirtualHover = element => {
    if (element === virtualHover) return;
    virtualHover?.classList.remove('virtual-hover');
    virtualHover = element;
    virtualHover?.classList.add('virtual-hover');
    tips.show(element);
  };
  const gameMouseButtons = new Set();
  let draggingMap = false;
  let edgePointer = null, lastEdgeDirection = null;
  wireInput.edgeScrollBlocked = () => true;
  const setEdgeDirection = direction => {
    if (direction === lastEdgeDirection) return;
    x.openbw_set_edge_scroll_direction(direction);
    lastEdgeDirection = direction;
    document.body.classList.toggle('classic-edge-scroll', direction > 0);
  };
  const clearEdgeScrolling = () => {
    edgePointer = null;
    setEdgeDirection(interfaceOptions.resolved.classic ? 0 : -1);
  };
  wireInput.updateEdgeScrolling = () => {
    if (!interfaceOptions.resolved.classic) { setEdgeDirection(-1); return; }
    if (!edgePointer || wireInput.edgeScrollBlocked()) { setEdgeDirection(0); return; }
    const pointer = locked() ? virtualClient() : edgePointer;
    if (!locked()) {
      const position = xy({ clientX: pointer[0], clientY: pointer[1] });
      vx = position[0]; vy = position[1];
    }
    setEdgeDirection(classicEdgeScrollDirection(...pointer, innerWidth, innerHeight));
  };
  window.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') { clearEdgeScrolling(); return; }
    edgePointer = [event.clientX, event.clientY];
    wireInput.updateEdgeScrolling();
    if (interfaceOptions.resolved.classic && !locked() && event.target !== canvas) {
      const [px, py] = xy(event);
      if (gameMouseButtons.has(0))
        x.openbw_mouse_move(Math.max(0, Math.min(canvas.width - 1, px)), Math.max(0, Math.min(canvas.height - 1, py)));
      else x.openbw_mouse_move(-1, -1);
    }
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', clearEdgeScrolling);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearEdgeScrolling(); });
  wireInput.refreshVirtualHover = () => setVirtualHover(locked() ? domUnderCursor() : null);
  canvas.addEventListener('mousemove', (e) => {
    if (draggingMap) {
      const bounds = canvas.getBoundingClientRect();
      x.openbw_pan(Math.round(-e.movementX * canvas.width / bounds.width), Math.round(-e.movementY * canvas.height / bounds.height));
      return;
    }
    if (locked()) {
      const r = canvas.getBoundingClientRect();
      const classic = interfaceOptions.resolved.classic;
      const width = classic ? (innerWidth - r.left) * canvas.width / r.width : canvas.width;
      const height = classic ? (innerHeight - r.top) * canvas.height / r.height : canvas.height;
      const gain = Number(interfaceOptions.resolved.sensitivity) / 100;
      vx = Math.max(0, Math.min(width - 1, vx + e.movementX * gain * canvas.width / r.width));
      vy = Math.max(0, Math.min(height - 1, vy + e.movementY * gain * canvas.height / r.height));
      const element = domUnderCursor();
      const overHud = !!element;
      setVirtualHover(element);
      x.openbw_set_hud_cursor?.(overHud ? 1 : 0);
      edgePointer = virtualClient();
      wireInput.updateEdgeScrolling();
      if (overHud && gameMouseButtons.has(0))
        x.openbw_mouse_move(Math.max(0, Math.min(canvas.width - 1, vx | 0)), Math.max(0, Math.min(canvas.height - 1, vy | 0)));
      else x.openbw_mouse_move(overHud ? -1 : vx | 0, overHud ? -1 : vy | 0);
      if (hudPresses.get(0)?.id === 'classic-minimap') wireInput.classicMinimapPointer?.('move', ...virtualClient(), 0, e.shiftKey, e.ctrlKey || e.metaKey);
      return;
    }
    setVirtualHover(null);
    const [px, py] = pos(e); x.openbw_mouse_move(px, py);
  });
  // Park the cursor off-screen when it leaves the canvas so edge-scrolling stops.
  canvas.addEventListener('mouseleave', () => {
    if (!locked() && !(interfaceOptions.resolved.classic && gameMouseButtons.has(0))) x.openbw_mouse_move(-1, -1);
  });
  canvas.addEventListener('mousedown', (e) => {
    if (interfaceOptions.open || wireInput.menu?.isOpen) return;
    const domDownEl = domUnderCursor();
    if (domDownEl) {
      hudPresses.set(e.button, domDownEl);
      if (domDownEl.id === 'classic-minimap') wireInput.classicMinimapPointer?.('down', ...virtualClient(), e.button, e.shiftKey, e.ctrlKey || e.metaKey);
      return;
    }
    if (e.button === 1 && interfaceOptions.resolved.middlePan === 'on') {
      e.preventDefault();
      draggingMap = true;
      clearEdgeScrolling();
      return;
    }
    gameMouseButtons.add(e.button);
    syncMods(e); const [px, py] = pos(e); x.openbw_mouse_button(1, sdlButton(e.button), px, py, e.detail || 1);
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 1 && draggingMap) { draggingMap = false; return; }
    const domDownEl = hudPresses.get(e.button);
    if (domDownEl) {
      hudPresses.delete(e.button);
      // Complete the DOM click if the release is still over the pressed element.
      const el = domUnderCursor();
      if (domDownEl.id === 'classic-minimap' && e.button === 0) wireInput.classicMinimapPointer?.('up');
      else if (e.button === 0 && el && (el === domDownEl || domDownEl.contains(el))) {
        const [clientX, clientY] = virtualClient();
        domDownEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX, clientY,
          shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey }));
      }
      return;
    }
    if (!gameMouseButtons.delete(e.button)) return;
    syncMods(e);
    let [px, py] = pos(e);
    if (interfaceOptions.resolved.classic) {
      px = Math.max(0, Math.min(canvas.width - 1, px));
      py = Math.max(0, Math.min(canvas.height - 1, py));
    }
    x.openbw_mouse_button(0, sdlButton(e.button), px, py, e.detail || 1);
    if (interfaceOptions.resolved.classic && !locked() && e.target !== canvas) x.openbw_mouse_move(-1, -1);
    // A game click while locked is an "outside" click for any open popup: hand the
    // close-on-outside-click handlers their canvas-targeted signal.
    if (e.button === 0 && locked()) canvas.click();
  });
  // Under lock the browser still delivers its native click to the canvas, which the
  // close-popup-on-outside-click handlers would see right after a routed DOM click
  // opened settings/help — instantly undoing it. Swallow trusted clicks while
  // locked; routed clicks are synthesized via el.click() (untrusted) and pass.
  window.addEventListener('click', (e) => {
    if (e.target === canvas && e.isTrusted && locked()) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('pointerlockchange', () => {
    if (!locked()) {
      cancelHudPresses();
      x.openbw_set_hud_cursor?.(0);
      setVirtualHover(null);
      clearEdgeScrolling();
    }
  });
  // Forward keys to the engine without shadowing the browser's own shortcuts.
  // The game only binds unmodified keys plus Ctrl+digit (control groups); anything
  // held with Cmd (meta) or Alt — Cmd+1 to switch tabs, Cmd+R to reload, … — is
  // left for the browser. The modifier keys themselves are always forwarded so the
  // engine can track held state (for select-all, shift-queue, group assign).
  const MOD_SC = new Set([224, 225, 228, 229]);
  if (!x.openbw_shortcut_card || !x.openbw_activate_command || !x.openbw_camera)
    throw new Error('This engine needs rebuilding for the interface controls. Rebuild the browser engine and any optional bot modules.');
  const physicalModifiers = new Set();
  const heldShortcuts = new Map();
  let capsLockState;
  const setModifiers = (ctrl, shift) => {
    x.openbw_key(ctrl ? 1 : 0, 0, 224); x.openbw_key(0, 0, 228);
    x.openbw_key(shift ? 1 : 0, 0, 225); x.openbw_key(0, 0, 229);
  };
  const restoreModifiers = () => {
    for (const scancode of MOD_SC) x.openbw_key(physicalModifiers.has(scancode) ? 1 : 0, 0, scancode);
  };
  wireInput.restoreModifiers = restoreModifiers;
  const readShortcutText = pointer => {
    const bytes = new Uint8Array(x.memory.buffer);
    let end = pointer;
    while (bytes[end]) end++;
    return new TextDecoder().decode(bytes.subarray(pointer, end));
  };
  let shortcutCache;
  wireInput.shortcuts = (card = readShortcutText(x.openbw_card())) => {
    const text = readShortcutText(x.openbw_shortcut_card());
    const contextual = interfaceOptions.resolved.commands === 'contextual';
    if (shortcutCache?.text === text && shortcutCache.card === card && shortcutCache.contextual === contextual)
      return shortcutCache.value;
    const rows = shortcuts.commandShortcuts(text);
    const visible = shortcuts.commandShortcuts(card)
      .filter(row => !contextual || (row.label !== 'Move' && !(row.label === 'Stop' && row.fields[2] === '0')))
      .map(row => row.command);
    const value = { rows, visible, context: text.split('\n')[0] };
    shortcutCache = {text, card, contextual, value};
    return value;
  };
  const shortcutError = text => {
    const bytes = new TextEncoder().encode(text), pointer = x.openbw_in_ptr(bytes.length);
    new Uint8Array(x.memory.buffer, pointer, bytes.length).set(bytes);
    x.openbw_post_message(bytes.length);
  };
  wireInput.shortcutError = shortcutError;
  wireInput.releaseKeys = () => {
    draggingMap = false;
    cancelHudPresses();
    tips.hide();
    clearEdgeScrolling();
    for (const scancode of heldShortcuts.values()) x.openbw_key(0, 0, scancode);
    heldShortcuts.clear();
    physicalModifiers.clear();
    for (const scancode of MOD_SC) x.openbw_key(0, 0, scancode);
    for (const button of gameMouseButtons) x.openbw_mouse_button(0, sdlButton(button),
      Math.max(0, Math.min(canvas.width - 1, vx | 0)), Math.max(0, Math.min(canvas.height - 1, vy | 0)), 1);
    gameMouseButtons.clear();
    x.openbw_render(performance.now());
  };
  window.addEventListener('blur', wireInput.releaseKeys);
  const nativeShortcut = (sym, scancode, event, ctrl = event.ctrlKey, shift = event.shiftKey) => {
    setModifiers(ctrl, shift);
    x.openbw_key(1, sym, scancode); x.openbw_key(0, sym, scancode);
    restoreModifiers();
    x.openbw_render(performance.now());
  };
  const key = (down) => (e) => {
    if ($('overlay').style.display !== 'none' || !$('mission-briefing').hidden || $('gameover').open) return;
    let press = down;
    if (e.code === 'CapsLock') {
      const state = e.getModifierState('CapsLock');
      if (!down) press = state !== capsLockState;
      capsLockState = state;
    }
    const sc = SCANCODE[e.code] || 0;
    if (MOD_SC.has(sc)) {
      if (down) physicalModifiers.add(sc); else physicalModifiers.delete(sc);
    }
    if (!down && heldShortcuts.has(e.code)) {
      x.openbw_key(0, 0, heldShortcuts.get(e.code)); heldShortcuts.delete(e.code);
    }
    if (interfaceOptions.open || (e.target.closest?.('button,summary') &&
        (e.key === 'Enter' || e.key === ' ') && !e.altKey && !e.ctrlKey && !e.metaKey &&
        (wireInput.menu?.isOpen || e.target.matches(':focus-visible'))) ||
        document.activeElement?.matches('input, select, textarea, [contenteditable="true"]')) {
      if (!down) x.openbw_key(0, 0, SCANCODE[e.code] || 0);
      if (!down && MOD_SC.has(sc)) restoreModifiers();
      return;
    }
    if (MOD_SC.has(sc)) {
      x.openbw_key(down ? 1 : 0, 0, sc);
      if (!down) restoreModifiers();
      return;
    }
    if (!press) return;
    document.body.classList.add('keyboard-input');
    const live = wireInput.menu?.isOpen ? { rows: [], visible: [] } : wireInput.shortcuts();
    const matches = shortcuts.resolveShortcut(e, live.rows, interfaceOptions.preferences.hotkeys, live.visible)
      .filter(row => !wireInput.menu?.isOpen || ['global:cancel', 'global:alternate-cancel',
        'ui:settings', 'ui:pause', 'ui:sound', 'ui:fullscreen', 'ui:objectives'].includes(row.id));
    if (!matches.length) return;
    if (matches.length === 1 && matches[0].id.startsWith('ui:quick-') && $('menu-save').hidden) return;
    e.preventDefault();
    if (matches.length > 1) {
      shortcutError(`Conflicting shortcut ${shortcuts.formatChord(shortcuts.eventChord(e))}: ${matches.map(row => row.label).join(', ')}. Open Options > Hotkeys.`);
      return;
    }
    const match = matches[0], id = match.id;
    if (match.command) {
      setModifiers(e.ctrlKey, e.shiftKey);
      if (shortcuts.activateCommand(x, match.command) < 0) shortcutError('This command is no longer available.');
      restoreModifiers();
      x.openbw_render(performance.now());
    } else if (id.startsWith('camera:')) {
      if (!down) return;
      const direction = { right: 79, left: 80, down: 81, up: 82 }[id.split(':')[1]];
      if (!heldShortcuts.has(e.code)) {
        heldShortcuts.set(e.code, direction); x.openbw_key(1, 0, direction); x.openbw_render(performance.now());
      }
    } else if (id.startsWith('group:')) {
      nativeShortcut(48 + Number(id.split(':')[2]), 0, e, id.split(':')[1] === 'assign');
    } else if (id === 'selection:next' || id === 'selection:previous') {
      nativeShortcut(0, 43, e, false, id === 'selection:previous');
    } else if (id === 'selection:alert') {
      nativeShortcut(0, 44, e);
    } else if (id === 'global:cancel' || id === 'global:alternate-cancel') {
      if (!wireInput.uiAction?.('global:cancel')) nativeShortcut(0, 41, e);
    } else if (!e.repeat) wireInput.uiAction?.(id);
  };
  window.addEventListener('keydown', key(true));
  window.addEventListener('keyup', key(false));

  // Trackpad / wheel scrolling pans the camera; pinch (Ctrl+wheel) zooms the view.
  // The zoom renders the engine at window/zoom and lets the pixelated CSS upscale
  // do the rest; 1x (native, the default) is the floor — never more zoomed out.
  // The engine keeps the minimap at constant size via the view scale.
  let zoomTimer = 0, lastZoomApply = 0, appliedZoom = viewZoom();
  const updateZoomButtons = () => {
    $('touch-zoom-out').disabled = zoom <= minimumZoom();
    $('touch-zoom-in').disabled = viewZoom() >= zoomMax();
    const options = interfaceOptions.resolved;
    if (options.classicTouch) updateHUDPlacement();
    const bounds = canvas.getBoundingClientRect();
    const scaleX = bounds.width / x.openbw_framebuffer_width();
    const scaleY = bounds.height / x.openbw_framebuffer_height();
    const wrap = $('wrap');
    const compact = coarsePointer() && !options.classicTouch;
    const safe = compact ? getComputedStyle(wrap, '::before') : null;
    const side = safe && (options.mirrored ? safe.paddingRight : safe.paddingLeft);
    const wrapStyle = getComputedStyle(wrap);
    const reserve = options.classicTouch && document.body.classList.contains('console-overdraw')
      ? parseFloat(wrapStyle.getPropertyValue('--ct-reserve')) : 0;
    const hiddenBottom = coarsePointer() ? parseFloat(wrapStyle.getPropertyValue('--view-bottom')) : 0;
    const overdraw = reserve + Math.min(hiddenBottom, Math.max(0, bounds.height - reserve - 240));
    x.openbw_set_hud_insets(compact ? Math.round(parseFloat(side) / scaleX) : 0,
      compact ? Math.round(parseFloat(safe.paddingBottom) / scaleY) : 0, Math.round(overdraw / scaleY));
    x.openbw_set_minimap_size(Math.round(interfaceOptions.minimapSize / scaleX));
    const mapRight = options.mirrored ? x.openbw_framebuffer_width() - x.openbw_minimap_bounds(0)
      : x.openbw_minimap_bounds(0) + x.openbw_minimap_bounds(2);
    const mapHeight = x.openbw_minimap_bounds(3);
    const inset = interfaceOptions.resolved.mirrored ? innerWidth - bounds.right : bounds.left;
    document.body.style.setProperty('--minimap-edge', `${Math.ceil(inset + mapRight * scaleX + 8)}px`);
    document.body.style.setProperty('--touch-rows', mapHeight * scaleY >= 90 ? '2' : '1');
    if (!options.classicTouch) updateHUDPlacement();
  };
  let lastHUDLayout = '';
  function updateHUDPlacement() {
    if (interfaceOptions.resolved.classicTouch) {
      lastHUDLayout = '';
      wireInput.updateTouchConsole?.();
      return;
    }
    const canvasBounds = canvas.getBoundingClientRect();
    const scaleX = canvasBounds.width / x.openbw_framebuffer_width();
    const scaleY = canvasBounds.height / x.openbw_framebuffer_height();
    const mirrored = interfaceOptions.resolved.mirrored;
    const mapRight = canvasBounds.left + (x.openbw_minimap_bounds(0) + x.openbw_minimap_bounds(2)) * scaleX;
    const mapLeft = canvasBounds.left + x.openbw_minimap_bounds(0) * scaleX;
    const mapTop = canvasBounds.top + x.openbw_minimap_bounds(1) * scaleY;
    const mapHeight = x.openbw_minimap_bounds(3) * scaleY;
    const card = $('card'), status = $('status'), wires = $('wires');
    const heading = card.querySelector('.card-heading');
    const cardBounds = card.getBoundingClientRect();
    const mission = $('mission-hud'), objectives = $('mission-objectives-text');
    const missionBounds = mission.getBoundingClientRect();
    const toolbar = $('topbar').getBoundingClientRect(), resources = $('resources').getBoundingClientRect();
    const timer = $('mission-countdown').getBoundingClientRect();
    const top = Math.max(resources.bottom, toolbar.bottom, timer.bottom) + 8;
    const touch = coarsePointer(), portrait = touch && innerWidth < innerHeight;
    const signature = [innerWidth, innerHeight, mapRight, mapLeft, mapTop, mapHeight, cardBounds.left,
      cardBounds.top, cardBounds.width, cardBounds.height, status.offsetHeight, wires.offsetHeight, wires.childElementCount, heading?.offsetHeight,
      missionBounds.top, missionBounds.width, missionBounds.height, resources.bottom, toolbar.right, toolbar.bottom, timer.bottom,
      interfaceOptions.resolved.objectiveButton, interfaceOptions.resolved.objectives, $('mission-leaderboard').offsetHeight,
      card.className, card.closest('#hud') ? 1 : 0, $('mission-objectives').open].join(':');
    if (signature === lastHUDLayout) return;
    lastHUDLayout = signature;
    const info = !!heading && !!card.closest('#hud') && !card.classList.contains('building-menu');
    const leftPanel = document.body.dataset.panelSide === 'left';
    const gapLeft = mirrored ? cardBounds.right + 8 : mapRight + 8;
    const gapRight = mirrored ? mapLeft - 8 : leftPanel ? innerWidth - 8 : cardBounds.left - 8;
    const stacked = info && !touch && gapRight - gapLeft < (innerWidth > innerHeight ? 96 : 160);
    const above = touch && info && (portrait || gapRight - gapLeft < 96) && !document.body.classList.contains('touch-targeting');
    document.body.classList.toggle('stacked-selection', stacked);
    const count = wires.childElementCount;
    const group = count > 1 && wires.parentElement === $('hud');
    const gap = group ? parseFloat(getComputedStyle(wires).columnGap) : 0;
    const groupWidth = group ? count * wires.firstElementChild.offsetWidth + (count - 1) * gap : 0;
    const safe = above ? getComputedStyle($('wrap'), '::before') : null;
    const paddingLeft = above ? parseFloat(safe.paddingLeft) : 0;
    const width = above ? canvasBounds.width - paddingLeft - parseFloat(safe.paddingRight) - 16 : stacked ? Math.max(96, innerWidth - gapLeft - 8)
      : Math.max(96, Math.min(Math.max(360, groupWidth), Math.floor(gapRight - gapLeft)));
    const left = above ? canvasBounds.left + paddingLeft + 8 : stacked ? gapLeft : Math.max(gapLeft, Math.min((innerWidth - width) / 2, gapRight - width));
    document.body.style.setProperty('--selection-left', `${Math.round(left)}px`);
    document.body.style.setProperty('--selection-width', `${Math.round(width)}px`);
    const single = touch && info && count === 1 && width >= 184 && !status.childElementCount;
    const safeBottom = Math.max(8, innerHeight - mapTop - mapHeight, touch ? innerHeight - canvasBounds.bottom + 4 : 0);
    const selectionBottom = above ? safeBottom + Math.max(mapHeight, cardBounds.height) + 5 : safeBottom;
    const rowCapacity = groupWidth ? Math.floor((width + gap) / (wires.firstElementChild.offsetWidth + gap)) : 0;
    const twoRows = touch && info && rowCapacity > 0 && count > rowCapacity && count <= 2 * rowCapacity &&
      innerHeight - selectionBottom - top >= 2 * wires.firstElementChild.offsetHeight + status.offsetHeight + 44;
    document.body.classList.toggle('single-selection', single);
    document.body.classList.toggle('two-row-selection', twoRows);
    const statusHeight = status.offsetHeight, wireHeight = wires.offsetHeight;
    const headingHeight = heading?.offsetHeight || 0;
    const statusGap = statusHeight ? 4 : 0, wireGap = wireHeight ? 4 : 0;
    const infoHeight = single ? Math.max(wireHeight, headingHeight)
      : info ? statusHeight + wireHeight + headingHeight + statusGap + wireGap : 0;
    document.body.style.setProperty('--selection-bottom', `${selectionBottom}px`);
    document.body.style.setProperty('--selection-wire-bottom', `${selectionBottom + statusHeight + statusGap}px`);
    document.body.style.setProperty('--selection-title-bottom', `${single ? selectionBottom : selectionBottom + statusHeight + statusGap + wireHeight + wireGap}px`);
    const strip = document.body.classList.contains('touch-building-menu');
    const raised = !strip && cardBounds.width && (stacked || leftPanel || (!touch && cardBounds.left < mapRight + 8));
    const bottom = raised ? safeBottom + Math.max(mapHeight, infoHeight) + 8 : safeBottom;
    document.body.style.setProperty('--hud-bottom', `${bottom}px`);
    const selectionTop = innerHeight - selectionBottom - infoHeight;
    document.body.style.setProperty('--map-height', `${Math.ceil(mapHeight)}px`);
    document.body.style.setProperty('--touch-info-height', `${above ? infoHeight + 8 : 0}px`);
    if (touch) {
      document.body.style.setProperty('--objective-width', `${Math.ceil(missionBounds.width)}px`);
      const bottomLimit = Math.min(cardBounds.height ? cardBounds.top : innerHeight, info ? selectionTop : innerHeight, mapTop);
      const space = Math.floor(bottomLimit - top - 5);
      document.body.style.setProperty('--caption-space', `${Math.max(0, space)}px`);
      // Reserve the same command space whether the objective tab is open or closed.
      const onScreen = !mission.hidden && interfaceOptions.resolved.objectives !== 'menu';
      const panelLeft = missionBounds.right - Math.min(270, innerWidth - 32);
      const panelTop = Math.ceil(Math.max(resources.bottom, timer.bottom, toolbar.right + 4 > panelLeft ? toolbar.bottom : 0) + 8);
      const summary = interfaceOptions.resolved.objectiveButton === 'right' ? 46 : 2;
      const board = $('mission-leaderboard');
      const boardHeight = board.hidden ? 0 : board.offsetHeight + 6;
      const reserve = onScreen ? panelTop + summary + boardHeight + 41 : top;
      document.body.style.setProperty('--hud-headroom', `${Math.max(top, reserve)}px`);
      document.body.style.setProperty('--objective-top', `${panelTop}px`);
      const objectiveLimit = Math.min(
        cardBounds.height && cardBounds.right > panelLeft ? cardBounds.top : innerHeight,
        info && left + width > panelLeft ? selectionTop : innerHeight,
        mapRight > panelLeft ? mapTop : innerHeight);
      const room = Math.floor(objectiveLimit - panelTop - summary - boardHeight - 5);
      document.body.style.setProperty('--objective-space', `${Math.max(0, room)}px`);
      return;
    }
    const firstButton = card.querySelector('.cmd')?.getBoundingClientRect().height || 0;
    const overlapsSelection = info && missionBounds.right > left && missionBounds.left < left + width;
    const ceiling = Math.min(innerHeight - bottom - firstButton - 16, overlapsSelection ? selectionTop - 8 : innerHeight);
    const dock = $('hud-objectives-dock').getBoundingClientRect();
    const extra = Math.max(0, missionBounds.height - dock.height);
    const textStyle = getComputedStyle(objectives);
    const fixedHeight = dock.height - objectives.getBoundingClientRect().height + parseFloat(textStyle.paddingTop) + parseFloat(textStyle.paddingBottom);
    const missionTop = !mission.hidden ? mission.getBoundingClientRect().top : top;
    document.body.style.setProperty('--objectives-text-room', `${Math.max(24, Math.min(innerHeight * .28, ceiling - Math.max(top, missionTop) - extra - fixedHeight))}px`);
    const missionBottom = !mission.hidden ? mission.getBoundingClientRect().bottom : top;
    document.body.style.setProperty('--hud-headroom', `${Math.max(top, missionBottom + 8)}px`);
  }
  wireInput.updateHUDPlacement = updateHUDPlacement;
  let layoutDirty = true;
  const invalidateLayout = () => { layoutDirty = true; };
  const layoutObserver = new ResizeObserver(invalidateLayout);
  for (const id of ['screen','card','wires','status','resources','topbar','mission-hud','mission-objectives','mission-countdown','mission-leaderboard','classic-console'])
    layoutObserver.observe($(id));
  interfaceOptions.subscribe(invalidateLayout);
  $('mission-objectives').addEventListener('toggle', invalidateLayout);
  wireInput.refreshLayout = () => {
    if (!layoutDirty) return;
    layoutDirty = false;
    interfaceOptions.refreshHUD();
    updateHUDPlacement();
    if (coarsePointer()) {
      const [width, height] = winSize();
      if (width !== x.openbw_framebuffer_width() || height !== x.openbw_framebuffer_height()) wireInput.resize();
    }
  };
  wireInput.updateMinimap = updateZoomButtons;
  const applyZoom = () => {
    zoomTimer = 0;
    lastZoomApply = performance.now();
    const k = appliedZoom / viewZoom();
    if (k === 1) return;
    appliedZoom = viewZoom();
    if (x.openbw_set_view_scale) x.openbw_set_view_scale(appliedZoom);
    x.openbw_resize(...winSize());
    // Zoom towards the cursor: the resize keeps the camera's top-left corner, so
    // pan by the cursor's shift to keep the map point under it fixed (the engine
    // clamps at map edges). The virtual cursor keeps its on-screen spot.
    x.openbw_pan(Math.round(vx * (1 - k)), Math.round(vy * (1 - k)));
    vx *= k; vy *= k;
    x.openbw_mouse_move(vx | 0, vy | 0);
    updateZoomButtons();
  };
  const setZoom = (value) => {
    zoom = Math.min(zoomMax(), Math.max(minimumZoom(), value));
    try { localStorage.setItem('openbw-zoom', zoom.toFixed(2)); } catch {}
    const since = performance.now() - lastZoomApply;
    if (since >= 30) { clearTimeout(zoomTimer); applyZoom(); }
    else if (!zoomTimer) zoomTimer = setTimeout(applyZoom, 30 - since);
    updateZoomButtons();
  };
  wireInput.resize = () => {
    cancelTouch();
    clearTimeout(zoomTimer);
    zoomTimer = 0;
    zoom = Math.min(zoom, zoomMax());
    appliedZoom = viewZoom();
    if (x.openbw_set_view_scale) x.openbw_set_view_scale(appliedZoom);
    x.openbw_resize(...winSize());
    updateZoomButtons();
  };
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (wireInput.menu?.isOpen || interfaceOptions.open) return;
    const scroller = domUnderCursor()?.closest('.command-grid, #status, #wires, #mission-objectives-text');
    if (scroller) {
      if (scroller.scrollWidth > scroller.clientWidth) scroller.scrollLeft += e.deltaX || e.deltaY;
      else scroller.scrollTop += e.deltaY;
      wireInput.refreshVirtualHover();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setZoom(viewZoom() * Math.exp(-e.deltaY * 0.01));
      return;
    }
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.height : 1;
    x.openbw_pan(Math.round(e.deltaX * scale), Math.round(e.deltaY * scale));
  }, { passive: false });

  const DOUBLE_TAP_MS = 300, MOVE_PX = 12, MOVE2 = MOVE_PX * MOVE_PX;
  const d2 = (ax, ay, bx, by) => (ax - bx) ** 2 + (ay - by) ** 2;
  let tt = null;
  let lastSelectionTap = null;
  const modes = wireInput.modes = createTouchModes();
  const park = () => x.openbw_mouse_move(-1, -1);
  const cameraPlacement = () => interfaceOptions.preferences.placement === 'camera' &&
    (x.openbw_placement_flags?.() & 3) === 1;
  const previewPlacement = (touch) => {
    const [px, py] = xy(touch);
    const offset = cameraPlacement() ? 0 : Math.round(40 * canvas.height / canvas.getBoundingClientRect().height);
    const point = [px | 0, Math.max(0, py - offset) | 0];
    if (!placementSurface(...point)) return;
    x.openbw_preview_placement(...point);
    x.openbw_render(performance.now());
  };
  function placementSurface(px, py) {
    return px >= 0 && py >= 0 && px < x.openbw_framebuffer_width() && py < x.openbw_framebuffer_height() &&
      !(px >= x.openbw_minimap_bounds(0) && py >= x.openbw_minimap_bounds(1) &&
        px < x.openbw_minimap_bounds(0) + x.openbw_minimap_bounds(2) &&
        py < x.openbw_minimap_bounds(1) + x.openbw_minimap_bounds(3));
  }
  const cancelTouch = () => {
    lastSelectionTap = null;
    if (!tt) return;
    if (tt.mode === 'box') {
      x.openbw_touch_box?.(0);
      x.openbw_mouse_button(0, 1, tt.x | 0, tt.y | 0, 1);
      x.openbw_render(performance.now());
    }
    x.openbw_key(0, 0, 225);
    tt = null;
    park();
  };
  const tap = (button, px, py, clicks = 1) => {
    x.openbw_key(modes.queue ? 1 : 0, 0, 225);
    x.openbw_mouse_move(px | 0, py | 0);
    x.openbw_mouse_button(1, button, px | 0, py | 0, clicks);
    x.openbw_mouse_button(0, button, px | 0, py | 0, clicks);
    x.openbw_render(performance.now());
    x.openbw_key(0, 0, 225);
  };
  const pressKey = (symbol, scancode = 0) => {
    x.openbw_key(1, symbol, scancode);
    x.openbw_key(0, symbol, scancode);
  };
  const clearInspect = () => {
    for (const command of document.querySelectorAll('#card .inspect')) {
      command.classList.remove('inspect');
      command.setAttribute('aria-expanded', 'false');
    }
  };
  const groupBar = document.querySelector('[data-touch-group]').parentElement;
  for (let n = 4; n <= 10; n++) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.touchGroup = button.textContent = String(n % 10);
    button.ariaLabel = `Group ${n % 10}`;
    groupBar.append(button);
  }
  const groupButtons = [...groupBar.children];
  const resizeGroups = prefs => groupButtons.forEach((button,i) => { button.hidden = i >= Number(prefs.groupCount); });
  resizeGroups(interfaceOptions.resolved);
  interfaceOptions.subscribe(resizeGroups);
  for (const button of groupButtons) {
    let holdTimer = 0, assigned = false;
    const save = () => {
      assigned = true;
      x.openbw_key(1, 0, 224);
      pressKey(button.dataset.touchGroup.charCodeAt(0));
      x.openbw_render(performance.now());
      x.openbw_key(0, 0, 224);
      button.classList.add('saved');
      if (interfaceOptions.resolved.haptics === 'on') navigator.vibrate?.(20);
      setTimeout(() => button.classList.remove('saved'), 800);
    };
    button.addEventListener('pointerdown', (event) => {
      assigned = false;
      button.classList.add('holding');
      holdTimer = setTimeout(save, interfaceOptions.resolved.holdMs);
      button.setPointerCapture(event.pointerId);
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
      button.addEventListener(event, () => { clearTimeout(holdTimer); button.classList.remove('holding'); });
    button.addEventListener('contextmenu', event => event.preventDefault());
    button.onclick = () => {
      if (!assigned) pressKey(button.dataset.touchGroup.charCodeAt(0));
      assigned = false;
    };
  }
  for (const [id, factor] of [['touch-zoom-out', 1 / 1.2], ['touch-zoom-in', 1.2]]) {
    $(id).onclick = () => {
      vx = canvas.width / 2; vy = canvas.height / 2;
      setZoom(viewZoom() * factor);
    };
  }
  updateZoomButtons();
  document.body.classList.add('playing');
  renderIcons(document);

  canvas.addEventListener('touchstart', (e) => {
    e.preventDefault();
    if (wireInput.menu?.isOpen) { wireInput.menu.close(); return; }
    clearInspect();
    if (e.touches.length >= 2) {
      if (tt?.mode === 'pinch') return;
      const first = e.touches[0], second = e.touches[1];
      const canTap = tt?.mode === 'pending';
      cancelTouch();
      tt = { mode: 'pinch', distance: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
        zoom, cx: (first.clientX + second.clientX) / 2, cy: (first.clientY + second.clientY) / 2,
        moved: false, canTap, target: xy(first) };
      return;
    }
    if (tt) return;
    const t = e.changedTouches[0];
    const [px, py] = xy(t);
    if (touchControls && x.openbw_cursor() === 2 && x.openbw_preview_placement) {
      const camera = cameraPlacement();
      tt = { id: t.identifier, mode: camera ? 'placement-pan' : 'placement', x: px, y: py,
        cx: t.clientX, cy: t.clientY, moved: false,
        confirm: camera && !!x.openbw_placement_contains?.(px | 0, py | 0) };
      if (!camera) previewPlacement(t);
      return;
    }
    tt = { id: t.identifier, x0: px, y0: py, x: px, y: py, cx: t.clientX, cy: t.clientY,
      mode: 'pending', holdAt: e.timeStamp + interfaceOptions.resolved.holdMs };
  }, { passive: false });

  canvas.addEventListener('touchmove', (e) => {
    if (!tt) return;
    e.preventDefault();
    if (tt.mode === 'pinch') {
      if (e.touches.length < 2) return;
      const first = e.touches[0], second = e.touches[1];
      const distance = Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY);
      const cx = (first.clientX + second.clientX) / 2, cy = (first.clientY + second.clientY) / 2;
      if (Math.abs(distance - tt.distance) > 4 || d2(cx, cy, tt.cx, tt.cy) > MOVE2) tt.moved = true;
      if (!tt.moved) return;
      [vx, vy] = xy({ clientX: cx, clientY: cy });
      const rectangle = canvas.getBoundingClientRect();
      x.openbw_pan(Math.round((tt.cx - cx) * canvas.width / rectangle.width),
        Math.round((tt.cy - cy) * canvas.height / rectangle.height));
      setZoom(tt.zoom * distance / Math.max(1, tt.distance));
      tt.cx = cx; tt.cy = cy;
      return;
    }
    const t = [...e.changedTouches].find((c) => c.identifier === tt.id);
    if (!t) return;
    if (tt.mode === 'placement') { previewPlacement(t); return; }
    const [px, py] = xy(t);
    const far = d2(t.clientX, t.clientY, tt.cx, tt.cy) > MOVE2;
    if (tt.mode === 'placement-pan') {
      if (tt.moved || far) {
        tt.moved = true;
        x.openbw_pan(tt.x - px, tt.y - py);
        x.openbw_render(performance.now());
        tt.x = px; tt.y = py;
      }
      return;
    }
    if (tt.mode === 'pending' && far) {
      if (e.timeStamp >= tt.holdAt) {
        tt.mode = 'box';
        x.openbw_touch_box?.(1);
        x.openbw_key(modes.queue ? 1 : 0, 0, 225);
        x.openbw_mouse_move(tt.x0, tt.y0);
        x.openbw_mouse_button(1, 1, tt.x0, tt.y0, 1);
        x.openbw_mouse_move(px, py);
      } else {
        tt.mode = 'pan';
      }
    } else if (tt.mode === 'pan') {
      x.openbw_pan(tt.x - px, tt.y - py);
    } else if (tt.mode === 'box') {
      x.openbw_mouse_move(px, py);
    }
    tt.x = px; tt.y = py;
  }, { passive: false });

  const endTouch = (e) => {
    if (!tt) return;
    e.preventDefault();
    if (tt.mode === 'pinch') {
      if (e.touches.length) return;
      if (!tt.moved && tt.canTap) tap(3, ...tt.target);
      tt = null; park();
      return;
    }
    const t = [...e.changedTouches].find((c) => c.identifier === tt.id);
    if (!t) return;
    let [px, py] = xy(t);
    if (tt.mode === 'placement' || tt.mode === 'placement-pan') {
      lastSelectionTap = null;
      if (tt.mode === 'placement' || (!tt.moved && !tt.confirm)) previewPlacement(t);
      else if (!tt.moved && tt.confirm && x.openbw_placement_contains?.(px | 0, py | 0)) {
        const confirm = wireInput.shortcuts().rows.find(row => row.command.startsWith('confirm:'));
        if (confirm?.fields[2] === '1') shortcuts.activateCommand(x, confirm.command);
      }
    } else if (tt.mode === 'box') {
      lastSelectionTap = null;
      x.openbw_mouse_button(0, 1, px, py, 1);
      x.openbw_render(performance.now());
      x.openbw_touch_box?.(0);
      x.openbw_key(0, 0, 225);
    } else if (tt.mode === 'pending') {
      const cursor = x.openbw_cursor();
      const targeting = cursor === 1 || cursor === 2 || cursor === 4;
      const now = performance.now();
      const prefs = interfaceOptions.resolved;
      const held = e.timeStamp >= tt.holdAt;
      if (!targeting && touchControls && !held && Number(prefs.radius)) {
        const radius = Math.round(Number(prefs.radius) * canvas.width / canvas.getBoundingClientRect().width);
        const snap = x.openbw_touch_snap?.(px,py,radius);
        if (snap) { px += (snap & 255) - 64; py += (snap >> 8) - 64; }
      }
      const action = !targeting && touchControls && resolveTouchAction(x, prefs, px, py, held, modes.queue);
      if (action === 2) {
        lastSelectionTap = null;
        x.openbw_render(now);
      } else {
        const button = targeting || action === 1 ? 1 : action === 3 || held ? 3 : !touchControls ? 1
          : x.openbw_touch_button ? x.openbw_touch_button(px | 0, py | 0) : 1;
        const selectionTap = button === 1 && !targeting && !held;
        const doubleTap = selectionTap && lastSelectionTap && now - lastSelectionTap.time <= DOUBLE_TAP_MS
          && d2(t.clientX, t.clientY, lastSelectionTap.x, lastSelectionTap.y) <= MOVE2;
        tap(button, px, py, doubleTap ? 2 : 1);
        lastSelectionTap = selectionTap && !doubleTap ? { time: now, x: t.clientX, y: t.clientY } : null;
      }
    } else lastSelectionTap = null;
    tt = null;
    park();
  };
  canvas.addEventListener('touchend', endTouch, { passive: false });
  canvas.addEventListener('touchcancel', cancelTouch, { passive: false });
}

// ---------------------------------------------------------------------------
// Boot
async function instantiateWasm(moduleName, imports, identify = false, prepared = null) {
  if (prepared) return { module: prepared, instance: await WebAssembly.instantiate(prepared, imports) };
  const url = './' + moduleName + (DEV ? '?t=' + Date.now() : '?v=' + BUILD);
  const response = await fetch(url, DEV ? { cache: 'no-store' } : {});
  if (!response.ok) {
    if (response.status === 404 && moduleName === 'portraits.wasm')
      throw new Error('Build the optional portraits.wasm module and reload.');
    if (response.status === 404 && moduleName !== 'openbw.wasm')
      throw new Error('Computer-opponent module ' + moduleName + ' is not built locally. Set all opponent slots to None.');
    throw new Error('Could not load ' + moduleName + ': HTTP ' + response.status + '.');
  }
  if ((response.headers.get('content-type') || '').toLowerCase().includes('text/html'))
    throw new Error('Received an HTML page instead of ' + moduleName + '. Check the server URL and reload the page.');
  const identity = identify ? response.clone() : null;
  let result;
  try {
    result = await WebAssembly.instantiateStreaming(response.clone(), imports);
  } catch {
    result = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  }
  if (identity) result.engineHash = await missionDigest(new Uint8Array(await identity.arrayBuffer()));
  return result;
}

// A headless bot replica: its own memory + WASI over the shared assets, silent (the
// rendered replica handles sound). Seats the full melee and attaches its bot. Used as the
// shadow sim for the second bot in a spectated bot-vs-bot — the Lockstep keeps it in sync.
async function makeBotReplica(assets, moduleName, slots, botSlot, w, h) {
  let memory;
  const env = {
    js_file_size: (i) => assets[i].length,
    js_read_data: (i, dst, off, n) => { new Uint8Array(memory.buffer).set(assets[i].subarray(off, off + n), dst); },
    js_bot_log: (ptr, len) => { if (BOT_LOG) console.log('%c[bot ' + botSlot + ']', 'color:#c90', new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len))); },
    js_sound_load: () => -1, js_sound_play: () => {}, js_sound_is_playing: () => 0, js_sound_stop: () => {}, js_sound_set_volume: () => {},
  };
  const { instance } = await instantiateWasm(moduleName, { wasi_snapshot_preview1: makeWasi(() => memory), env });
  const x = instance.exports;
  memory = x.memory;
  x._initialize();
  const pairs = new Int32Array(slots.length * 2);
  slots.forEach((s, i) => { pairs[2 * i] = s.slot; pairs[2 * i + 1] = s.race; });
  const p = x.openbw_in_ptr(pairs.byteLength);
  new Uint8Array(memory.buffer, p, pairs.byteLength).set(new Uint8Array(pairs.buffer));
  x.openbw_init_mp(w, h, botSlot, slots.length);
  x.openbw_bot_attach(botSlot);
  return { x, memory };
}

// ---------------------------------------------------------------------------
// session: { slots: [{slot, race}], mySlot, link, delay }
// Single-player is one slot with no link and zero delay; 1v1 is two slots, a PeerLink,
// and a few frames of input delay. Both peers must pass an identical `slots` list.
// Bot-vs-bot spectate adds { spectate:true, bot:{slot,module}, bot2:{slot,module} }.
async function boot(session) {
  loading.stage(0, 'Checking game files…');
  const recordId = session.mission && resolveCampaignMission(session.mission.id, session.mission.variant).assetId;
  let briefingActive = !!session.mission;
  let sessionFailed = false;
  let missionTicks = 0;
  let recovering = !!session.resume;
  let saveBeforeLeave = () => {};
  const missionTurns = [];
  // Audio is created LAZILY on the first user gesture, never during boot. The constructor
  // is a synchronous IPC to Chrome's shared audio service; on a reload the old game's
  // context is being torn down in the same renderer, and constructing a new one in that
  // window can block the main thread indefinitely — the "reload, then the next game hangs
  // and Chrome offers to kill the page" freeze. By the first click/keypress the teardown
  // is long finished (and a gesture is also what the autoplay policy wants). Sounds the
  // engine loads before then are stashed as raw WAVs and decoded when audio comes up.
  let audioCtx = null, masterGain = null, effectsGain, narrationGain;
  const narrationChannel = 63;
  const pendingWavs = {};    // id -> Uint8Array, loaded before the context existed
  let muted = false;
  try { muted = localStorage.getItem('openbw-muted') === '1'; } catch {}
  const ensureAudio = () => {
    if (audioCtx) {
      if (audioCtx.state === 'suspended' && $('briefing-pause').textContent !== 'Resume') audioCtx.resume();
      return;
    }
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
    catch (e) { console.warn('[audio] no AudioContext — running silent:', e && e.message); return; }
    masterGain = audioCtx.createGain();
    masterGain.connect(audioCtx.destination);
    effectsGain = audioCtx.createGain();
    narrationGain = audioCtx.createGain();
    effectsGain.connect(masterGain);
    narrationGain.connect(masterGain);
    syncVolume();
    for (const id of Object.keys(pendingWavs)) { decodeWav(+id, pendingWavs[id]); delete pendingWavs[id]; }
  };
  addEventListener('pointerdown', ensureAudio);
  addEventListener('keydown', ensureAudio);
  addEventListener('pagehide', () => {
    saveBeforeLeave();
    sessionFailed = true;
    removeEventListener('pointerdown', ensureAudio);
    removeEventListener('keydown', ensureAudio);
    if (audioCtx) audioCtx.close().catch(() => {});
  });

  const muteBtn = $('mute');
  const syncVolume = () => {
    if (!masterGain) return;
    const { volume, effects, narration } = interfaceOptions.preferences;
    masterGain.gain.value = muted ? 0 : volume / 100;
    effectsGain.gain.value = effects / 100;
    narrationGain.gain.value = narration / 100;
  };
  const applyMute = () => {
    syncVolume();
    setIcon(muteBtn, muted ? 'volume-x' : 'volume-2');
    const label = muted ? 'Unmute sound' : 'Mute sound';
    muteBtn.title = label + (shortcutHint('ui:sound') ? ` (${shortcutHint('ui:sound')})` : '');
    muteBtn.setAttribute('aria-label', label);
  };
  $('topbar').style.display = 'flex';
  muteBtn.onclick = () => {
    muted = !muted;
    try { localStorage.setItem('openbw-muted', muted ? '1' : '0'); } catch {}
    applyMute();
    ensureAudio();
  };
  applyMute();

  // Black-box recorder for the intermittent 100%-CPU wedge: stamp each boot stage and a
  // once-a-second run heartbeat into localStorage, which survives a killed renderer. After
  // a freeze, a fresh tab's console shows where the last life ended:
  //   localStorage.getItem('openbw-heartbeat')
  const hb = (stage) => { try { localStorage.setItem('openbw-heartbeat', stage + ' @' + new Date().toISOString()); } catch {} };
  hb('boot:start');

  const assets = session.prepared?.assets || await loadAssets(session.mapFile || MAP_LOCAL, session.mission, session.signal);
  session.signal?.throwIfAborted();
  hb('boot:assets-loaded');

  let memory;
  const getMemory = () => memory;

  // Web Audio bridge for native_sound (web/wasm_backend.cpp): decode WAV bytes
  // to AudioBuffers keyed by id, then play/stop them per channel. pan is always
  // 0 from the engine, so we don't bother panning.
  const soundBuffers = [];   // id -> AudioBuffer | null while decoding
  const soundChannels = [];  // channel -> { source, gain, playing }
  const pendingPlay = {};    // id -> {channel, volume} requested before decode finished
  const gainFor = (v) => Math.min(1, Math.max(0, v / 128));
  const playBuffer = (buf, channel, volume, speaker) => {
    if (!audioCtx) return;
    const prev = soundChannels[channel];
    if (prev && prev.source) { try { prev.source.stop(); } catch {} }
    const source = audioCtx.createBufferSource();
    source.buffer = buf;
    const gain = audioCtx.createGain();
    gain.gain.value = gainFor(volume);
    source.connect(gain).connect(channel >= narrationChannel - 1 ? narrationGain : effectsGain);
    const rec = { source, gain, speaker, playing: true };
    source.onended = () => { if (soundChannels[channel] === rec) rec.playing = false; };
    soundChannels[channel] = rec;
    source.start();
  };
  const decodeWav = (id, wav) => {
    audioCtx.decodeAudioData(wav.buffer).then((b) => {
      if (sessionFailed) return;
      soundBuffers[id] = b;
      // A play requested while still decoding would be silently dropped
      // (a one-shot sound like a selection ack) — fire it now that it's ready.
      const p = pendingPlay[id];
      if (p) { delete pendingPlay[id]; playBuffer(b, p.channel, p.volume, p.speaker); }
    }, () => {});
  };
  const audio = {
    js_sound_load(ptr, size) {
      const id = soundBuffers.length;
      soundBuffers.push(null);
      const wav = new Uint8Array(memory.buffer, ptr, size).slice();   // copy out of wasm memory
      if (audioCtx) decodeWav(id, wav);
      else pendingWavs[id] = wav;   // decoded when the first gesture brings audio up
      return id;
    },
    js_sound_play(id, channel, volume) {
      if (id < 0 || recovering) return;
      const speaker = x.openbw_portrait_speaker?.() ?? -1;
      if (soundBuffers[id]) playBuffer(soundBuffers[id], channel, volume, speaker);
      else pendingPlay[id] = { channel, volume, speaker };
    },
    js_sound_is_playing: (channel) => (soundChannels[channel] && soundChannels[channel].playing ? 1 : 0),
    js_sound_stop(channel) {
      const c = soundChannels[channel];
      if (c && c.source) { try { c.source.stop(); } catch {} c.playing = false; }
    },
    js_sound_set_volume(channel, volume) {
      const c = soundChannels[channel];
      if (c) c.gain.gain.value = gainFor(volume);
    },
  };

  const env = {
    js_file_size: (index) => assets[index].length,
    js_read_data: (index, dst, offset, n) => {
      new Uint8Array(memory.buffer).set(assets[index].subarray(offset, offset + n), dst);
    },
    // A bot module (e.g. McRave) routes its Logger here; mirror it to the console in debug.
    js_bot_log: (ptr, len) => {
      if (!BOT_LOG) return;
      const s = new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, len));
      // Crash recorder: the last bot line survives a killed renderer, so a wedged game
      // can be localized afterwards (localStorage.getItem('openbw-botlog') in a new tab).
      try { localStorage.setItem('openbw-botlog', s.slice(0, 200)); } catch {}
      console.log('%c[bot]', 'color:#f90', s);
    },
    ...audio,
  };

  loading.stage(2, 'Starting engine…');
  const imports = { wasi_snapshot_preview1: makeWasi(getMemory), env };
  // In dev, a unique URL + no-store defeats Chrome's aggressive HTTP/compiled-
  // wasm caching so rebuilds are picked up. In production we want the opposite:
  // let the browser cache and reuse the compiled module across visits.
  // Any build whose SHA wasn't stamped in by CI is a local/dev build — including one served
  // to a phone over a LAN IP. Treat it as dev so the wasm is fetched fresh (the ?v=__BUILD__
  // cache-buster is a constant locally, so a plain fetch would serve a stale, skewed wasm).
  // BUILD is replaced by CI with the commit SHA (see .github/workflows/container.yml), so a
  // new deploy fetches a fresh wasm URL instead of a stale cached one. Locally it stays
  // the '__BUILD__' placeholder and we cache-bust per load instead.
  // vs-Computer loads a bot-enabled module (sandbox + BWAPI server + the chosen bot);
  // each exports the same surface plus openbw_bot_*, so everything else is identical.
  const wasmName = session.bot ? session.bot.module : 'openbw.wasm';
  hb('boot:wasm-fetch');
  const { instance, engineHash } = await instantiateWasm(wasmName, imports, !!session.mission, session.prepared?.module);
  const x = instance.exports;
  memory = x.memory;
  const saveCompatibility = session.mission ? { mission: session.mission.id, ...(session.mission.variant ? { variant: session.mission.variant } : {}), packHash: session.mission.pack.sha256, engineHash, assetHashes: assets.slice(0, 3).map(cyrb53) } : null;
  const recoveryStorage = session.resume ? await campaignSaves() : null;
  const updatedEngine = !!session.resume && session.resume.engineHash !== engineHash;
  if (session.resume) recoveryStorage.validateCampaignSave(session.resume, saveCompatibility, { allowEngineMismatch: true });

  const canvas = $('screen');
  const ctx = canvas.getContext('2d');

  hb('boot:engine-init');
  session.signal?.throwIfAborted();
  loading.stage(3, session.resume ? 'Checking saved game…' : 'Preparing the game…');
  zoom = Math.min(zoom, zoomMax());
  x._initialize();
  const { slots, mySlot, link = null, delay = 0 } = session;
  if (session.mission) {
    const pointer = x.openbw_campaign_capabilities();
    const bytes = new Uint8Array(memory.buffer);
    let end = pointer;
    while (bytes[end]) end++;
    const capabilities = new Set(new TextDecoder().decode(bytes.subarray(pointer, end)).trim().split('\n'));
    const missing = session.mission.requirements.filter(required => !capabilities.has(required));
    if (missing.length) throw new Error('Unsupported mission operations: ' + missing.join(', '));
    x.openbw_init_campaign(...winSize(), session.mission.race, session.mission.humanSlot, session.mission.createStartingUnits ? 1 : 0);
  } else if (slots.length > 1) {
    // Hand the slot list to the wasm as int32 [slot, race] pairs via the scratch buffer.
    const pairs = new Int32Array(slots.length * 2);
    slots.forEach((s, i) => { pairs[2 * i] = s.slot; pairs[2 * i + 1] = s.race; });
    const p = x.openbw_in_ptr(pairs.byteLength);
    new Uint8Array(memory.buffer, p, pairs.byteLength).set(new Uint8Array(pairs.buffer));
    x.openbw_init_mp(...winSize(), mySlot, slots.length);
  } else {
    x.openbw_init(...winSize(), slots[0].race, slots[0].slot);
  }
  hb('boot:engine-ready');
  if (!session.mission && !link && !session.bot) {
    if (session.practice?.resources) x.openbw_debug_resources(2000, 1000);
    if (session.practice?.reveal) x.openbw_reveal_map();
  }
  // Attach the BWAPI read-view so the bot can drive its slot (vs-Computer only).
  if (session.bot) { hb('boot:bot-attach'); x.openbw_bot_attach(session.bot.slot); hb('boot:bot-attached'); }
  // Bot-vs-bot spectate: reveal the whole map and stand up the second bot on a shadow
  // replica that the Lockstep keeps bit-identical. This one (x) is the rendered spectator
  // view — full UI, sound, pause, input — with the human as an onlooker (Lockstep bot2 path).
  let shadow = null, bot2 = null;
  if (session.spectate && session.bot2) {
    x.openbw_reveal_map();
    x.openbw_set_spectator(1);   // no unit voices; resource HUD follows the selected unit
    shadow = await makeBotReplica(assets, session.bot2.module, slots, session.bot2.slot, ...winSize());
    bot2 = { slot: session.bot2.slot };
  }
  const applyCommandPresentation = () => {
    const options = interfaceOptions.resolved;
    x.openbw_minimap_right?.(options.mirrored);
    x.openbw_assist?.(options.armyPriority === 'on', !link && options.repeatBuild === 'on', options.returnSelection === 'on');
    x.openbw_view_settings?.(Number(options.edgeSpeed), ['selected', 'damaged', 'all'].indexOf(options.bars));
    x.openbw_set_command_presentation(options.commands === 'contextual' ? 1 : 2,
      options.buildings === 'strip' ? 1 : 2, options.unavailable === 'hide' ? 1 : 2);
  };
  applyCommandPresentation();
  wireInput(canvas, x);
  // View zoom + native cursor overlay (feature-detected: a stale module falls back
  // to the engine-drawn cursor and a zoom-scaled minimap).
  if (x.openbw_set_view_scale) x.openbw_set_view_scale(viewZoom());
  if (x.openbw_set_external_cursor && x.openbw_cursor_rgba) x.openbw_set_external_cursor(1);

  // Settings popup (⚙, top-left). Order/rally lines are off by default; the choice
  // persists. Wired here because it drives the wasm, which is now instantiated.
  const settingsBtn = $('settingsbtn'), optLines = $('opt-lines');
  const gameMenu = createGameMenu(() => {
    wireInput.capture.release();
    wireInput.releaseKeys();
    x.openbw_mouse_move(-1, -1);
  }, open => classicHud.menuChanged(open));
  wireInput.menu = gameMenu;
  let showLines = false;
  try { showLines = localStorage.getItem('openbw-order-lines') === '1'; } catch {}
  optLines.checked = showLines;
  x.openbw_set_order_lines(showLines ? 1 : 0);
  settingsBtn.onclick = (e) => {
    e.stopPropagation();
    gameMenu.toggle();
  };
  optLines.onchange = () => {
    try { localStorage.setItem('openbw-order-lines', optLines.checked ? '1' : '0'); } catch {}
    x.openbw_set_order_lines(optLines.checked ? 1 : 0);
  };
  const fsBtn = $('opt-fullscreen');
  const appMode = navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches
    || (window.matchMedia('(display-mode: fullscreen)').matches && !fullscreenElement());
  const root = document.documentElement;
  const requestFullscreen = document.fullscreenEnabled !== false && root.requestFullscreen
    ? () => root.requestFullscreen()
    : document.webkitFullscreenEnabled !== false && (root.webkitRequestFullscreen || root.webkitRequestFullScreen)
      ? () => (root.webkitRequestFullscreen || root.webkitRequestFullScreen).call(root) : null;
  const updateFullscreenButton = () => {
    const active = !!fullscreenElement();
    fsBtn.disabled = appMode || !requestFullscreen;
    const action = active ? 'Exit fullscreen' : 'Enter fullscreen';
    const label = appMode ? 'App mode' : !requestFullscreen ? 'Fullscreen unavailable'
      : action + (!coarsePointer() && shortcutHint('ui:fullscreen') ? ` (${shortcutHint('ui:fullscreen')})` : '');
    setIcon(fsBtn, active ? 'minimize' : 'maximize');
    $('fullscreen-label').textContent = label;
    fsBtn.setAttribute('aria-label', label);
    fsBtn.setAttribute('aria-pressed', String(active));
    fsBtn.title = !requestFullscreen && !appMode
      ? 'On iPhone, use Safari Share > Add to Home Screen, leave Open as Web App enabled, then launch the Home Screen icon.' : label;
  };
  updateFullscreenButton();
  const toggleFullscreen = async () => {
    if (appMode || !requestFullscreen) return;
    try {
      if (fullscreenElement()) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else await document.webkitExitFullscreen();
      } else await requestFullscreen();
      updateFullscreenButton();
    } catch {
      updateFullscreenButton();
      fsBtn.title = 'Fullscreen was not permitted by this browser.';
    }
  };
  fsBtn.onclick = () => {
    gameMenu.close();
    toggleFullscreen();
  };
  // In fullscreen, capture Esc with the Keyboard Lock API (Chromium): a TAP of Esc is
  // delivered to the game — so Esc keeps working as cancel, and it no longer drops
  // pointer lock — while HOLDING Esc exits fullscreen (the browser shows the hint).
  // Browsers without the API keep today's behavior (Esc exits; Alt-Esc covers cancel).
  const fullscreenChanged = () => {
    updateFullscreenButton();
    requestAnimationFrame(() => wireInput.resize());
    if (fullscreenElement()) {
      if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock(['Escape']).catch(() => {});
      // Lock only on an opted-in map click. Unlocking restores the browser pointer
      // to the lock origin, which must never be the fullscreen button.
    } else {
      navigator.keyboard?.unlock?.();
    }
  };
  document.addEventListener('fullscreenchange', fullscreenChanged);
  document.addEventListener('webkitfullscreenchange', fullscreenChanged);

  $('edit-hotkeys').onclick = () => interfaceOptions.show('hotkeys');
  // Save the recorded game as a StarCraft .rep. Our command stream already is BW's action
  // format, so the wasm just serialises what it recorded — opens in BW and replay tools.
  const saveReplay = (btn) => {
    const ptr = x.openbw_save_replay(), len = x.openbw_replay_len();
    if (!ptr || !len) { if (btn) btn.textContent = 'Nothing recorded'; return; }
    const bytes = new Uint8Array(memory.buffer, ptr, len).slice();   // copy: the buffer is reused
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url; a.download = `openbw-${stamp}.rep`; a.click();
    URL.revokeObjectURL(url);
    if (btn) { const t = btn.textContent; btn.textContent = `Saved (${(len / 1024) | 0} KB)`;
               setTimeout(() => { btn.textContent = t; }, 2500); }
  };

  // End-of-game score screen: outcome, per-player unit/building/resource/score totals from
  // the sim, and the save-replay button (a replay is only worth keeping once it's done).
  let gameOverShown = false;
  const toMainMenu = () => location.replace(session.mission ? campaignMenuAddress(session.mission.id) : sandboxAddress());
  if (!link && !session.mission && !session.mapFile?.startsWith('custom:')) {
    $('restart-sandbox').hidden = false;
    $('restart-sandbox').onclick = () => {
      if (confirm('Restart with the last saved sandbox setup? The current game will end.')) {
        location.replace(sandboxAddress('restart'));
      }
    };
  }
  const showGameOver = (title, won) => {
    if (gameOverShown) return;
    wireInput.capture.release();
    wireInput.tips.hide();
    gameOverShown = true;
    touchUI.showHud();
    touchUI.syncWake();
    $('go-progress').textContent = session.mission && won ? `Mission ${playingTitle} complete.` : playingContext;
    if (session.mission) {
      stopNarration();
      $('mission-caption').hidden = true;
      if (won && !campaignDebug) campaignSaves().then(storage => storage.deleteCampaignSave(`auto:${session.mission.id}`))
        .catch(error => console.warn('Could not clear the completed mission autosave', error));
      if (won && !campaignDebug) {
        try { saveCampaignVictory(session.mission.id, readCString(x.openbw_mission_string(x.openbw_mission_next_scenario()))); }
        catch { $('go-progress').textContent += ' Progress could not be saved.'; }
      }
      const next = campaignNextMission(session.mission.id, readCString(x.openbw_mission_string(x.openbw_mission_next_scenario())));
      $('go-next').hidden = !won || !next;
      $('go-next').disabled = !!next && !campaignUnlocked(next);
      $('go-next').onclick = () => location.replace(campaignAddress(next, null, true));
    }
    // openbw_stats returns a C-string pointer, not a JS string — read it out of wasm memory.
    const ptr = x.openbw_stats();
    const rows = (ptr ? readCString(ptr) : '').split('\n');
    const secs = Math.round((+(rows.shift() || '0\t0').split('\t')[1] || 0) / (session.mission ? 16 : 24));
    const players = rows.filter(Boolean).map(line => line.split('\t').map(Number));
    const t = $('go-title');
    t.textContent = title;
    t.className = won === true ? 'win' : won === false ? 'lose' : '';
    gameMenu.close();
    campaignUI.presentResult(players, secs, campaignDebug ? null : recordId, won);
    // The game's decided — you can't concede one you've already won or lost, so the
    // settings menu's "Resign" turns into "Back to main menu".
    resignArmed = false;
    resignBtn.textContent = 'Back to main menu';
    resignBtn.classList.replace('danger', 'backmenu');
  };
  $('go-replay').onclick = (e) => saveReplay(e.currentTarget);
  $('go-close').onclick = () => { x.openbw_reveal_map(); $('gameover').close(); };
  $('go-new').onclick = toMainMenu;
  $('go-new').textContent = session.mission ? 'Campaign Menu' : 'New game';
  $('go-replay').hidden = !!session.mission;
  $('go-retry').hidden = !session.mission;
  $('go-retry').onclick = () => {
    location.replace(campaignAddress(session.mission.id, null, true, session.mission.variant || ''));
  };

  // Debug (?debug in the URL): force a win/lose to exercise the game-over screen without
  // playing to elimination. Bypasses the competitive gate, so it works in single-player.
  let debugResourcesPending = false;
  if (/(\?|&)debug\b/.test(location.search)) {
    $('opt-debug').style.display = 'block';
    $('dbg-victory').onclick = () => { gameMenu.close(); x.openbw_debug_outcome(1); };
    $('dbg-defeat').onclick = () => { gameMenu.close(); x.openbw_debug_outcome(2); };
    $('dbg-resources').onclick = () => { gameMenu.close(); x.openbw_debug_resources(2000, 1000); };
    $('dbg-reveal').onclick = () => { gameMenu.close(); x.openbw_reveal_map(); };
    // Not while spectating: a cheat mutates only the rendered replica, desyncing the shadow.
    debugResourcesPending = !session.spectate && !session.mission;
    if (session.mission) $('opt-debug').style.display = 'none';
  }

  // Chat (Enter to open). Messages go into the same log the sim uses for eliminations, via
  // openbw_post_message. In a 1v1 they're relayed to the peer over the control channel; in
  // single-player debug the input doubles as a cheat console.
  const isDebug = /(\?|&)debug\b/.test(location.search);
  const chatInput = $('chatinput');
  const postLog = (text) => {
    const bytes = new TextEncoder().encode(text);
    const p = x.openbw_in_ptr(bytes.length);
    new Uint8Array(memory.buffer, p, bytes.length).set(bytes);
    x.openbw_post_message(bytes.length);
  };
  const CHEATS = {
    'show me the money':     () => (x.openbw_debug_resources(10000, 10000), 'resources granted'),
    'black sheep wall':      () => (x.openbw_reveal_map(), 'map revealed'),
    'there is no cow level': () => (x.openbw_debug_outcome(1), 'victory'),
    'game over man':         () => (x.openbw_debug_outcome(2), 'defeat'),
  };
  const sendChat = (raw) => {
    const text = raw.trim();
    if (!text) return;
    if (!link && isDebug) {
      const cheat = CHEATS[text.toLowerCase()];
      if (cheat) { postLog('Cheat: ' + cheat()); return; }
    }
    if (link) link.sendControl({ t: 'chat', text });
    postLog('You: ' + text);
  };
  const closeChat = () => { chatInput.value = ''; chatInput.blur(); chatInput.style.display = 'none'; };
  window.addEventListener('keydown', (e) => {
    if (interfaceOptions.open || e.defaultPrevented) return;
    if (document.activeElement === chatInput) {
      if (e.key === 'Enter') { sendChat(chatInput.value); closeChat(); e.preventDefault(); }
      else if (e.key === 'Escape') { closeChat(); e.preventDefault(); }
      return;
    }
  });

  // Resign: one confirming click (no blocking dialog), then concede via the sim.
  const resignBtn = $('opt-resign');
  let resignArmed = false;
  resignBtn.onclick = () => {
    if (gameOverShown) { gameMenu.close(); toMainMenu(); return; }
    if (!resignArmed) { resignArmed = true; resignBtn.textContent = 'Confirm — resign?'; return; }
    resignArmed = false; resignBtn.textContent = 'Resign game';
    gameMenu.close();
    x.openbw_resign();
    if (session.mission && paused) pauseBtn.click();
  };
  document.addEventListener('click', (e) => {
    if (resignArmed && e.target !== resignBtn) { resignArmed = false; resignBtn.textContent = 'Resign game'; }
  });

  // Follow the window size (debounced). The frame loop below picks up the new
  // framebuffer dimensions automatically.
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => wireInput.resize(), 150);
  });

  $('overlay').style.display = 'none';

  // Fixed-timestep simulation on a timer, rendering on requestAnimationFrame.
  // A self-rescheduling timeout (rather than setInterval) advances one frame per fire
  // — so returning to a hidden tab resumes at normal speed instead of fast-forwarding a
  // backlog — while letting the interval change on the fly for the speed control. rAF is
  // paused while hidden, so we simply don't render then. Pausing just skips the step;
  // rendering and input keep running, so you can still look around and give orders.
  let paused = false, waiting = false, stepMs = 42;   // 42 ms ≈ 24 Hz "fastest" game speed
  try { stepMs = +localStorage.getItem('openbw-speed') || 42; } catch {}
  if (session.mission) stepMs = 42;

  // Local input is serialised to BW command bytes rather than applied directly; the
  // lockstep queue drains them, schedules them, and applies every player's batch before
  // stepping. Single-player is just a one-player session with zero input delay, so solo
  // play runs the exact code path multiplayer will — versioned by net.js's BUILD query so
  // a deploy can't pair a fresh openbw.js with a stale net.js.
  const { Lockstep, PeerDepartures } = await import('./net.js?v=' + BUILD);
  let localOrder = 0;
  const lockstep = new Lockstep({
    x, memory,
    slots: slots.map((s) => s.slot),
    localSlot: mySlot,
    delay,
    send: (msg) => { if (link && msg.t === 'turn') link.sendTurn(msg.f, msg.d); },
    bot: session.bot || null,
    shadow, bot2,   // set only when spectating a bot-vs-bot match
    onTurn: (tick, owner, bytes) => {
      if (owner === mySlot && !session.spectate) localOrder++;
      if (!session.mission) return;
      if (owner !== mySlot) throw new Error('Unexpected campaign input owner.');
      missionTurns.push({ tick, bytes: Array.from(bytes) });
    },
  });
  let dropped = null;   // set when the peer is gone
  let over = false;     // game finished (win / lose / disconnect) — stop stepping
  let rejectPeer = () => {};
  let departures = null;
  const dropBtn = $('dropbtn');
  if (link) {
    const peerSlot = slots.find((s) => s.slot !== mySlot).slot;
    const group = slots.length > 2;
    const remoteSlot = player => session.playerSlots ? session.playerSlots[player] : peerSlot;
    const isCoordinator = () => departures ? departures.isCoordinator() : session.isHost;
    link.frameOf = () => lockstep.frame;

    // End the multiplayer game cleanly: stop stepping, release the peer, and show a final
    // banner. Used for a disconnect, a host-authority kick, and a manual drop after a stall.
    const endMp = (banner) => {
      if (dropped) return;
      over = true;
      dropped = dropped || banner;
      if (!group) lockstep.dropSlot(peerSlot);
      dropBtn.style.display = 'none';
      departures?.close();
      try { link.close(); } catch {}
      setBanner(banner, 0);
      showGameOver(banner, !group && /Victory/.test(banner) ? true : null);
    };
    // The host is the authority: a peer sending turns for illegal frames, or whose sim has
    // diverged, is dropped rather than allowed to stall or corrupt the game.
    const kick = (why) => {
      if (dropped) return;
      console.warn('[mp] dropping peer:', why);
      if (isCoordinator()) link.sendControl({ t: 'kick', why });
      endMp(`Opponent dropped — ${why}`);
    };
    rejectPeer = kick;
    // The channel closed or failed mid-game: in a 1v1, the opponent leaving is a win.
    link.onClose = player => {
      if (dropped) return;
      if (departures) departures.lost(player);
      else endMp('Opponent left — Victory!');
    };
    // Manual escape hatch shown after a long stall.
    dropBtn.textContent = 'Drop disconnected player';
    dropBtn.onclick = () => {
      if (!departures) { endMp('Opponent left — Victory!'); return; }
      const missing = lockstep.missing(lockstep.frame);
      for (const [player, slot] of Object.entries(session.playerSlots)) if (missing.includes(slot) && Number(player) !== link.localSlot) departures.lost(Number(player));
    };

    // setTurnHandler (not a plain assignment) so turns that arrived while we were still
    // loading get replayed instead of dropped — they are never retransmitted.
    link.setTurnHandler((frame, bytes, player) => {
      const r = lockstep.receiveTurn(remoteSlot(player), frame, bytes);
      if (!r.ok && isCoordinator()) kick(r.why);
      else if (!r.ok) console.warn('[mp] bad peer turn:', r.why);
    });

    // Periodic desync probe: both peers hash their sim at the same frames and compare.
    link.onControl = (msg, player) => {
      if (session.playerSlots && !Object.hasOwn(session.playerSlots, player)) return;
      if (departures?.handle(msg, player)) return;
      if (departures && !departures.has(player)) return;
      if (msg.t === 'kick') { if (!session.playerSlots || player === departures?.coordinator()) endMp(`Disconnected — ${String(msg.why || 'kicked').slice(0, 160)}`); return; }
      if (msg.t === 'chat') { postLog('Opponent: ' + String(msg.text || '').slice(0, 80)); return; }
      if (msg.t !== 'sum') return;
      if (!Number.isInteger(msg.f) || msg.f < 0 || msg.f % SUM_EVERY !== 0 || msg.f > lockstep.frame + lockstep.horizon() || !Number.isInteger(msg.h) || msg.h < 0 || msg.h > 0xffffffff) return;
      const mine = mySums.get(msg.f);
      if (mine === undefined) {
        if (msg.f < lockstep.frame) return;
        if (!peerSums.has(msg.f)) peerSums.set(msg.f, new Map());
        peerSums.get(msg.f).set(player, msg.h);
        return;
      }
      if (mine !== msg.h && isCoordinator()) kick(`desync at frame ${msg.f}`);
      else if (mine !== msg.h) endMp('Desynced — game ended');
    };
    if (session.playerSlots) departures = new PeerDepartures({
      lockstep, player: link.localSlot, playerSlots: session.playerSlots,
      send: (message, player = null) => link.sendControl(message, player), detach: player => link.remove(player),
      onError: error => endMp('Connection recovery failed: ' + error.message),
    });
    for (const [player] of session.pendingNetwork?.closed || []) departures?.lost(player);
    for (const [message, player] of session.pendingNetwork?.controls || []) link.onControl(message, player);
  }
  const mySums = new Map(), peerSums = new Map();
  const SUM_EVERY = 240;   // ~10 s at "fastest"
  if (!session.mission) {
    const m = MAPS.find((e) => e.file === (session.mapFile || MAP_LOCAL));
    const actual = x.openbw_start_locations();
    if (m && actual && m.starts !== actual)
      console.warn(`[map] ${m.name}: table says ${m.starts} start locations, map has ${actual}`);
    // Same cross-check for the lobby's size/tileset (from the openbw_map_* exports).
    if (m) {
      const w = x.openbw_map_w(), h = x.openbw_map_h(), ts = TILESETS[x.openbw_map_tileset()];
      if (m.w !== w || m.h !== h || m.tileset !== ts)
        console.warn(`[map] ${m.name}: table says ${m.w}×${m.h} ${m.tileset}, map is ${w}×${h} ${ts}`);
    }
  }
  if (DEV) window.__bw = { x, memory, lockstep, link };   // dev-only debugging handle

  // Pace the sim off wall-clock instead of one frame per timer tick, so a hiccup is made
  // up rather than permanently lost. Frames are never skipped — lockstep requires every
  // peer to simulate every frame in order — we only choose when to run them, so
  // determinism is unaffected. The debt is capped so a long stall resumes promptly
  // instead of fast-forwarding for ages.
  //
  // NOTE: this does NOT rescue a backgrounded tab. Browsers throttle hidden-tab timers to
  // ~1 Hz, and lockstep deliberately never lets a peer run more than `delay` frames ahead
  // of the other, so a hidden peer can only burst ~delay frames per wake-up (~5 fps at
  // delay 4) and drags its opponent down with it. That bound is the correctness property,
  // not a bug; raising `delay` trades input lag for it. In real play both windows are
  // visible and this never applies — but two tabs in one window will crawl.
  // MAX_BURST_MS bounds one timer fire by wall time as well: with an expensive bot a
  // 32-frame burst could block the main thread for over a second — including while a
  // reload's navigation was waiting on the running task, which wedged the page.
  const MAX_CATCHUP = 32, MAX_DEBT_MS = 2000, MAX_BURST_MS = 40;
  // After our own verdict we keep feeding the lockstep for a grace window, so a finished
  // player doesn't starve the peer's turns before it reaches its own verdict. Without this
  // the loser goes `over`, stops sending turns, and the winner stalls on "Waiting for
  // opponent" a few frames short of detecting the win.
  const OVER_GRACE_MS = 5000;
  const readCStringAt = (ptr) => {
    const mem = new Uint8Array(memory.buffer);
    let end = ptr; while (mem[end]) end++;
    return new TextDecoder().decode(mem.subarray(ptr, end));
  };
  let stepTimer, stepClock = performance.now(), lastProgress = performance.now(), overSince = 0;
  let lastHb = 0;   // heartbeat pacing (see the black-box recorder)
  const runStepLoop = () => {
    let burstMs = 0;
    if (!briefingActive && !paused && !dropped && (!over || (link && (slots.length > 2 || performance.now() - overSince < OVER_GRACE_MS)))) {
      const now = performance.now();
      if (now - stepClock > MAX_DEBT_MS) stepClock = now - MAX_DEBT_MS;
      let budget = Math.min(Math.floor((now - stepClock) / stepMs), MAX_CATCHUP);
      let advanced = 0;
      // Heartbeat brackets the tick burst: if a wedge leaves 'run:pre-tick' as the last
      // stamp, the spin is inside the engine step; 'run:frame=N' means we returned.
      if (now - lastHb > 1000) { hb('run:pre-tick frame=' + lockstep.frame); }
      while (budget-- > 0 && performance.now() - now < MAX_BURST_MS && lockstep.tick()) {
        advanced++;
        if (session.mission) { missionTicks++; consumeMissionEvents(); }
        if (session.mission && x.openbw_outcome()) break;
      }
      if (now - lastHb > 1000) {
        hb('run:frame=' + lockstep.frame);
        lastHb = now;
        // Vision tripwire: an intermittent report of seeing the opponent's vision in a
        // normal game — if the sim's vision state ever goes abnormal, name it loudly and
        // persist the evidence (survives a closed tab).
        const va = x.openbw_vision_anomaly ? x.openbw_vision_anomaly() : 0;
        if (va) {
          const dump = readCStringAt(x.openbw_debug_dump());
          console.warn('[vision] anomaly ' + va + ': ' + dump.split('\n')[0]);
          try { localStorage.setItem('openbw-vision', 'anomaly ' + va + ' frame=' + lockstep.frame + ' ' + dump.split('\n')[0]); } catch {}
        }
      }
      burstMs = performance.now() - now;
      stepClock += advanced * stepMs;      // only consume the time we actually simulated
      const stepped = advanced > 0;
      if (stepped) lastProgress = now;
      if (stepped && debugResourcesPending) { x.openbw_debug_resources(2000, 1000); debugResourcesPending = false; }
      // Victory/defeat comes straight out of the shared sim, so both peers reach the
      // same verdict on the same frame without exchanging anything. Stop stepping once
      // it's decided — rendering and panning keep working so you can look around.
      if (stepped && !over) {
        const o = x.openbw_outcome();
        if (o) { over = true; overSince = now; showGameOver(o === 1 ? 'Victory!' : 'Defeat', o === 1); }
      }
      // Hysteresis: only claim we're waiting after a sustained gap with no progress.
      // Reacting to a single late turn made the banner flicker. After a long stall, offer
      // to drop the opponent (their turns never resumed).
      const stall = (link && !over) ? (now - lastProgress) : 0;
      waiting = stall > 1500;
      dropBtn.style.display = stall > 8000 && !lockstep.networkPaused ? 'block' : 'none';
      updateBanner();
      // Desync probe: both peers hash the same frames and compare. Sampled after the step,
      // so both label it with the same post-step frame number.
      if (stepped && link && !dropped && !over && lockstep.frame % SUM_EVERY === 0) {
        const h = x.openbw_checksum() >>> 0;
        const peers = peerSums.get(lockstep.frame);
        mySums.set(lockstep.frame, h);
        while (mySums.size > 8) mySums.delete(mySums.keys().next().value);
        if (peers) {
          peerSums.delete(lockstep.frame);
          if ([...peers.values()].some(peer => peer !== h)) rejectPeer(`desync at frame ${lockstep.frame}`);
        }
        link.sendControl({ t: 'sum', f: lockstep.frame, h });
      }
    }
    // Tick faster than the frame interval so catch-up stays responsive; the loop itself
    // decides how many frames are actually due.
    // The gap also scales with how long this burst took: an expensive sim must fall
    // behind real time rather than saturate the main thread — a page with no idle time
    // can't render or take input and looks frozen even while the sim advances.
    stepTimer = setTimeout(stepLoop, Math.max(8, stepMs >> 1, burstMs * 0.7));
  };
  const failSession = error => {
    if (sessionFailed) return;
    sessionFailed = true;
    over = true;
    clearTimeout(stepTimer);
    stopNarration();
    if (session.mission) campaignFailure(error);
    else { setBanner('Game stopped: ' + error.message, 0); console.error(error); }
  };
  const stepLoop = () => {
    if (sessionFailed) return;
    try { runStepLoop(); } catch (error) { failSession(error); }
  };
  if (!recovering) stepTimer = setTimeout(stepLoop, stepMs);

  // Reload is how players go back to the main menu, and a same-origin reload reuses the
  // renderer process — so anything the page doesn't release outlives it. AudioContexts
  // hold one of ~6 per-process hardware slots until close(); leaking one per reload
  // eventually makes the next boot's `new AudioContext()` fail. Also stop the step timer
  // so no catch-up burst fires mid-teardown, and drop the debug handle to help the GC
  // reclaim the (large) wasm memory sooner.
  addEventListener('pagehide', () => {
    clearTimeout(stepTimer);
    sessionFailed = true;
    stopNarration();
    try { if (link) link.close(); } catch {}
    if (DEV) window.__bw = null;
  });

  // Pause/resume, shown like a video player (⏸ while running, ▶ while paused). The
  // ︎ text selector keeps the glyphs monochrome. A big "Paused" banner also shows.
  const pauseBtn = $('pausebtn'), pausedEl = $('paused');
  const pausedSpan = pausedEl.querySelector('span');
  // No pause in multiplayer: lockstep means a local pause just stops feeding turns and
  // stalls the opponent, who sees "Waiting for opponent" until you resume. Hiding it
  // reflows the flex row, so the remaining icons shift left rather than leaving a gap.
  pauseBtn.style.display = link ? 'none' : '';
  $('menu-pause').hidden = !!link;
  $('menu-pause').onclick = () => { gameMenu.close(); pauseBtn.click(); };
  interfaceOptions.setMissionActive(!!session.mission);
  // One centre banner serves every state: an explicit message (disconnect/desync) wins,
  // otherwise paused, otherwise blocked waiting on a peer's turn.
  let bannerText = null, bannerOverride = '', bannerTimer = 0;
  const updateBanner = () => {
    const t = bannerOverride || (paused ? 'Paused' : waiting ? 'Waiting for opponent…' : '');
    if (t === bannerText) return;
    bannerText = t;
    pausedSpan.textContent = t;
    pausedEl.style.display = t ? 'flex' : 'none';
  };
  // ms = 0 keeps it up permanently (a fatal state); otherwise it clears itself.
  const setBanner = (t, ms) => {
    bannerOverride = t;
    clearTimeout(bannerTimer);
    if (ms) bannerTimer = setTimeout(() => { bannerOverride = ''; updateBanner(); }, ms);
    updateBanner();
  };
  const applyPause = () => {
    pauseBtn.classList.toggle('is-paused', paused);
    pauseBtn.title = (paused ? 'Resume' : 'Pause') + (shortcutHint('ui:pause') ? ` (${shortcutHint('ui:pause')})` : '');
    pauseBtn.ariaLabel = paused ? 'Resume' : 'Pause';
    $('menu-pause-label').textContent = paused ? 'Resume game' : 'Pause game';
    for (const button of [pauseBtn, $('menu-pause')]) setIcon(button, paused ? 'play' : 'pause');
    updateBanner();
  };
  pauseBtn.onclick = () => {
    paused = !paused;
    // On resume, forget the wall-clock debt from the pause so the step loop doesn't
    // fast-forward to "catch up".
    if (!paused) stepClock = performance.now();
    applyPause();
    x.openbw_set_paused?.(paused ? 1 : 0);   // freeze game input in the sim too
  };
  applyPause();
  let optionsPausedGame = false;
  interfaceOptions.setGameHooks({
    volume: syncVolume,
    open() {
      gameMenu.close();
      wireInput.capture.release();
      x.openbw_mouse_move(-1, -1);
      wireInput.releaseKeys();
      optionsPausedGame = !link && !paused;
      if (optionsPausedGame) pauseBtn.click();
    },
    close() {
      if (optionsPausedGame && paused) pauseBtn.click();
      optionsPausedGame = false;
    },
    shortcuts: () => wireInput.shortcuts(),
  });

  // Game speed lives in the settings popup; the value is the ms per sim frame.
  const optSpeed = $('opt-speed');
  optSpeed.value = String(stepMs);
  optSpeed.disabled = !!session.mission;
  optSpeed.onchange = () => {
    stepMs = +optSpeed.value || 42;
    try { localStorage.setItem('openbw-speed', String(stepMs)); } catch {}
  };

  // Command card overlay: openbw_card() returns "title\nKEY\tLabel\n…".
  const cardEl = $('card');
  const dec = new TextDecoder();
  let lastCard = '', lastBtnSig = null, lastTouchCard = '';
  let touchBuildOrder = [], buildPointerX = 0, buildDragged = false;
  const readCString = (ptr) => {
    const mem = new Uint8Array(memory.buffer);
    let end = ptr; while (mem[end]) end++;
    return dec.decode(mem.subarray(ptr, end));
  };
  // Render a unit's sprite icon (by unit id) to a cached data URL. The engine hands
  // back RGBA pixels in wasm memory valid only until the next openbw_icon call, so we
  // copy them into a canvas immediately and memoize the resulting data URL by id.
  const iconCache = new Map();
  const iconCanvas = document.createElement('canvas');
  const ictx = iconCanvas.getContext('2d');
  const iconURL = (id) => {
    if (iconCache.has(id)) return iconCache.get(id);
    const ptr = x.openbw_command_icon ? x.openbw_command_icon(id) : id < 228 ? x.openbw_icon(id) : 0;
    const w = x.openbw_icon_w(), h = x.openbw_icon_h();
    let url = '';
    if (ptr && w && h) {
      iconCanvas.width = w; iconCanvas.height = h;
      const img = ictx.createImageData(w, h);
      img.data.set(new Uint8Array(memory.buffer, ptr, w * h * 4));
      ictx.putImageData(img, 0, 0);
      url = iconCanvas.toDataURL();
    }
    iconCache.set(id, url);
    return url;
  };
  let portraitPlayer;
  const getPortraitPlayer = () => portraitPlayer ??= createPortraitPlayer(assets, instantiateWasm, makeWasi);
  const classicHud = createClassicHud({ engine: x, options: interfaceOptions, race: x.openbw_player_race(), iconURL, wireInput,
    speaking: () => {
      const id = x.openbw_portrait_unit?.();
      if (id === undefined) return null;
      return id >= 0 && soundChannels.some(record => record?.playing && record.speaker === id);
    },
    createPlayer: getPortraitPlayer });
  const touchUI = setupTouch({options: interfaceOptions, engine: x, menu: gameMenu, enabled: coarsePointer, modes: wireInput.modes,
    inGame: () => !briefingActive && !gameOverShown && !sessionFailed && !recovering, session,
    read: readCString, notify: wireInput.shortcutError, visibilityChanged: classicHud.visibilityChanged});
  classicHud.apply();

  const missionDecoder = new TextDecoder('windows-1252');
  const missionText = pointer => {
    const bytes = new Uint8Array(memory.buffer);
    let end = pointer;
    while (bytes[end]) end++;
    return missionDecoder.decode(bytes.subarray(pointer, end)).replace(/[\x01-\x09\x0b-\x1f\x7f]/g, '');
  };
  const missionString = index => index ? missionText(x.openbw_mission_string(index)) : '';
  const playingTitle = session.mission?.title || (x.openbw_map_name ? missionText(x.openbw_map_name()) : '') || 'Custom map';
  const playingContext = `${session.mission ? 'Mission' : 'Map'}: ${playingTitle}`;
  $('settings-context').textContent = playingContext;
  const objectiveUpdates = createObjectiveUpdates();
  let objectiveNoticeUntil = 0;
  const objectivesViewed = () => !document.hidden && !briefingActive && !interfaceOptions.open &&
    (interfaceOptions.preferences.objectives === 'menu'
      ? gameMenu.isOpen && gameMenu.page === 'objectives'
      : !gameMenu.isOpen && $('mission-objectives').open);
  const renderObjectives = campaignUI.createObjectivePanel($('mission-objectives-text'), x, recordId);
  const updateObjectives = text => {
    const viewed = objectivesViewed();
    const state = objectiveUpdates.update(text, { viewed, recovering });
    renderObjectives(text, viewed);
    if (state.announce) {
      objectiveNoticeUntil = performance.now() + 5000;
      $('objective-update-announcement').replaceChildren(document.createTextNode('Objectives updated. Open Objectives to review.'));
    }
    if (!state.unread) objectiveNoticeUntil = 0;
    $('objective-update').hidden = !state.unread || performance.now() >= objectiveNoticeUntil;
    const inMenu = interfaceOptions.preferences.objectives === 'menu';
    $('settingsbtn').classList.toggle('objectives-unread', state.unread && inMenu);
    $('menu-objectives').classList.toggle('objectives-unread', state.unread);
    $('objective-unread-badge').hidden = !state.unread;
    $('touch-objectives').classList.toggle('objectives-unread', state.unread);
    if (state.unread && inMenu) $('settingsbtn').setAttribute('aria-describedby', 'objective-update-announcement');
    else $('settingsbtn').removeAttribute('aria-describedby');
  };
  $('objective-update').onclick = () => {
    if (interfaceOptions.preferences.objectives === 'menu') gameMenu.show('objectives');
    else $('mission-objectives').open = true;
    updateObjectives(missionText(x.openbw_mission_objectives()));
  };
  const narratorName = type => type === 106 ? 'Adjutant' : type === 23 ? 'Edmund Duke' : type === 19 ? 'Jim Raynor' : missionText(x.openbw_mission_unit_name(type));
  let captionUntil = 0;
  let lastMissionSequence = 0;
  function stopNarration() {
    audio.js_sound_stop(narrationChannel);
    audio.js_sound_stop(narrationChannel - 1);
    for (const id of Object.keys(pendingPlay)) if (pendingPlay[id].channel >= narrationChannel - 1) delete pendingPlay[id];
  }
  function playNarration(index, channel = narrationChannel) {
    if (!index || sessionFailed || recovering) return;
    audio.js_sound_stop(channel);
    for (const id of Object.keys(pendingPlay)) if (pendingPlay[id].channel === channel) delete pendingPlay[id];
    x.openbw_mission_play_sound(index, channel);
  }
  function consumeMissionEvents() {
    const stream = readCString(x.openbw_mission_events()).trim();
    if (!stream) return;
    for (const line of stream.split('\n')) {
      const [generation, sequence, owner, type, location, text, sound, time, modifier, unit, adjustment] = line.split('\t').map(Number);
      if (generation !== 1 || sequence !== lastMissionSequence + 1 || owner !== mySlot) throw new Error('Invalid mission presentation sequence.');
      lastMissionSequence = sequence;
      if (type === 7 || type === 8) playNarration(sound, type === 8 ? narrationChannel - 1 : narrationChannel);
      if (!recovering && (type === 7 || type === 9)) {
        const original = missionString(text);
        const message = coarsePointer() ? touchMessage(original) : { text: original, tip: false };
        const speaker = type === 7 ? narratorName(unit) : message.tip ? 'Tip' : '';
        const log = $('mission-log');
        if (!log.childElementCount) log.replaceChildren();
        const entry = document.createElement('p');
        entry.textContent = (speaker ? `${speaker}: ` : '') + message.text;
        log.append(entry);
        if (log.childElementCount > 60) log.firstElementChild.remove();
        if (message.tip && interfaceOptions.resolved.tips === 'off') continue;
        $('mission-caption-text').textContent = message.text;
        $('mission-caption-text').scrollTop = 0;
        $('mission-caption').scrollTop = 0;
        $('mission-caption-speaker').textContent = speaker;
        $('mission-caption').hidden = false;
        const duration = type === 7 ? x.openbw_mission_transmission_time(time, adjustment, modifier) : 7000;
        captionUntil = missionTicks + Math.ceil(Math.max(3000, duration) / 42);
      }
      if (type === 12) updateObjectives(missionString(text));
    }
    x.openbw_mission_ack(lastMissionSequence);
  }
  let captionLayout = '';
  function updateMissionHud() {
    if (!session.mission || briefingActive) return;
    updateObjectives(missionText(x.openbw_mission_objectives()));
    const remaining = x.openbw_mission_countdown();
    const countdown = $('mission-countdown');
    countdown.hidden = remaining <= 0;
    if (!countdown.hidden) countdown.textContent = `Time Left: ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
    const leaderboard = readCString(x.openbw_mission_leaderboard()).trim();
    $('mission-leaderboard').hidden = !leaderboard;
    if (leaderboard) {
      const lines = leaderboard.split('\n');
      const [title, unit] = lines.shift().split('\t').map(Number);
      const label = missionString(title) || missionText(x.openbw_mission_unit_name(unit));
      $('mission-leaderboard').textContent = [label, ...lines.map(line => { const [owner, count] = line.split('\t').map(Number); return `${owner === mySlot ? 'You' : `Player ${owner + 1}`}: ${count}`; })].join('  ');
    }
    if (missionTicks >= captionUntil) $('mission-caption').hidden = true;
    const caption = $('mission-caption');
    if (coarsePointer()) {
      if (interfaceOptions.resolved.dialogue === 'audio') caption.hidden = true;
      return;
    }
    if (!caption.hidden) {
      const signature = [innerWidth, innerHeight, captionUntil, $('mission-hud').offsetHeight,
        $('topbar').offsetHeight, $('resources').offsetHeight, $('hud').offsetHeight,
        $('wires').offsetHeight, $('status').offsetHeight, classicHud.active, interfaceOptions.resolved.scale].join(':');
      if (signature === captionLayout) return;
      captionLayout = signature;
      caption.style.left = '';
      caption.style.width = '';
      caption.style.top = '';
      caption.style.transform = '';
      caption.style.maxHeight = '';
      const viewport = canvas.getBoundingClientRect();
      const leftLimit = Math.max(12, viewport.left + 8);
      const rightLimit = Math.min(innerWidth - 12, viewport.right - 8);
      const topLimit = Math.max(8, viewport.top + 8, $('topbar').getBoundingClientRect().bottom + 8, $('resources').getBoundingClientRect().bottom + 8);
      let bottomLimit = Math.min(innerHeight - 8, viewport.bottom - 8);
      caption.style.maxHeight = `${Math.max(44, bottomLimit - topLimit)}px`;
      const bounds = caption.getBoundingClientRect();
      const objectives = $('mission-hud').getBoundingClientRect();
      if (bounds.left < objectives.right && bounds.right > objectives.left && bounds.top < objectives.bottom && bounds.bottom > objectives.top) {
        const available = objectives.left - leftLimit - 8;
        if (available >= 280) {
          caption.style.left = `${leftLimit}px`;
          caption.style.width = `${Math.min(bounds.width, available)}px`;
          caption.style.transform = 'none';
        } else caption.style.top = `${objectives.bottom + 8}px`;
      }
      let placed = caption.getBoundingClientRect();
      if (placed.left < leftLimit || placed.right > rightLimit) {
        caption.style.left = `${leftLimit}px`;
        caption.style.width = `${Math.min(placed.width, rightLimit - leftLimit)}px`;
        caption.style.transform = 'none';
        placed = caption.getBoundingClientRect();
      }
      for (const element of [$('status'), $('wires'), $('card').querySelector('.card-heading'), $('card').querySelector('.command-grid')]) {
        if (!element) continue;
        const bounds = element.getBoundingClientRect();
        if (bounds.width && bounds.height && bounds.top > topLimit && placed.left < bounds.right && placed.right > bounds.left) bottomLimit = Math.min(bottomLimit, bounds.top - 8);
      }
      caption.style.maxHeight = `${Math.max(24, bottomLimit - topLimit)}px`;
      placed = caption.getBoundingClientRect();
      if (placed.bottom > bottomLimit || placed.top < topLimit)
        caption.style.top = `${Math.max(topLimit, Math.min(placed.top, bottomLimit - placed.height))}px`;
    }
  }
  let briefingPlaying = false, briefingIndex = 0, briefingClock = 0, briefingUntil = 0, briefingLast = 0;
  let briefingActions = [];
  let briefingTalkingUntil = 0;
  let briefingPaused = false;
  const briefing = $('mission-briefing');
  const transcript = $('briefing-transcript');
  const pauseBriefing = paused => {
    briefingPaused = paused;
    briefingLast = performance.now();
    $('briefing-pause').textContent = paused ? 'Resume' : 'Pause';
    $('briefing-state').textContent = paused ? 'Paused' : 'Playing';
    if (audioCtx) (paused ? audioCtx.suspend() : audioCtx.resume()).catch(error => console.warn('Briefing audio unavailable', error));
  };
  const briefingPortraits = new Map();
  const briefingMovie = $('briefing-movie'), briefingIcon = $('briefing-portrait');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let activeSlot;
  function showBriefingPortrait(slot, until = 0) {
    activeSlot = slot;
    briefingTalkingUntil = until;
    const unit = briefingPortraits.get(slot);
    briefingMovie.hidden = true;
    briefingIcon.hidden = unit === undefined;
    $('briefing-speaker').textContent = unit === undefined ? '' : narratorName(unit);
    $('briefing-speaker-row').classList.toggle('transmitting', unit !== undefined && until > briefingClock);
    if (unit !== undefined) briefingIcon.src = iconURL(unit);
    portraitPlayer?.reset();
  }
  function renderBriefingPortrait() {
    const unit = briefingPortraits.get(activeSlot);
    if (unit === undefined || document.hidden) return;
    const mode = interfaceOptions.resolved.briefingPortraits;
    const animate = mode === 'archive' || (mode === 'auto' && !reducedMotion.matches);
    const talking = briefingClock < briefingTalkingUntil;
    const playing = animate && getPortraitPlayer().render(briefingMovie, unit, activeSlot, 0, talking);
    if (briefingMovie.hidden === playing) {
      briefingMovie.hidden = !playing;
      briefingIcon.hidden = playing;
    }
  }
  function briefingFrame(now) {
    if (!briefingActive || !briefingPlaying || briefingPaused) return;
    if (!document.hidden) briefingClock += Math.min(100, Math.max(0, now - briefingLast));
    briefingLast = now;
    while (briefingPlaying && briefingClock >= briefingUntil && briefingIndex < briefingActions.length) {
      const [type, text, sound, time, slot, amount, modifier, unit] = briefingActions[briefingIndex++];
      $('briefing-progress').value = briefingIndex;
      if (type === 1) briefingUntil = briefingClock + Math.max(0, time);
      if (type === 2 || type === 8) playNarration(sound, type === 2 ? narrationChannel - 1 : narrationChannel);
      if (type === 3 || type === 8) {
        $('briefing-text').textContent = missionString(text);
        $('briefing-text').scrollTop = 0;
        $('briefing-body').scrollTop = 0;
      }
      if (type === 4) $('briefing-objectives').textContent = missionString(text);
      if (type === 5) { briefingPortraits.set(slot, unit); showBriefingPortrait(slot); }
      if (type === 6) {
        briefingPortraits.delete(slot);
        if (activeSlot === slot) showBriefingPortrait(undefined);
      }
      if (type === 7) showBriefingPortrait(slot, briefingClock + Math.max(0, time));
      if (type === 8) {
        briefingUntil = briefingClock + x.openbw_mission_transmission_time(time, amount, modifier);
        showBriefingPortrait(slot, briefingUntil);
      }
      if (type === 3 || type === 8) {
        const entry = document.createElement('p');
        const speaker = type === 8 ? $('briefing-speaker').textContent : '';
        const line = (speaker ? `${speaker}: ` : '') + $('briefing-text').textContent;
        if (type === 8 && sound) {
          const replay = document.createElement('button');
          replay.type = 'button';
          replay.textContent = `▶ ${line}`;
          replay.onclick = () => {
            stopNarration();
            if (briefingPlaying) {
              briefingPaused = true;
              $('briefing-pause').textContent = 'Resume';
              $('briefing-state').textContent = 'Paused';
            }
            ensureAudio();
            if (audioCtx?.state === 'suspended') audioCtx.resume().catch(error => console.warn('Cannot replay audio', error));
            playNarration(sound);
          };
          entry.append(replay);
        } else entry.textContent = line;
        transcript.querySelector('div').append(entry);
        transcript.hidden = false;
      }
      if (type === 9 && session.mission.id === 'tutorial') $('briefing-skip-tutorial').hidden = false;
    }
    if (briefingIndex === briefingActions.length && briefingClock >= briefingUntil) {
      briefingPlaying = false;
      briefingTalkingUntil = 0;
      $('briefing-pause').hidden = $('briefing-advance').hidden = true;
      $('briefing-state').textContent = 'Complete';
      if (!campaignDebug) campaignUI.updateRecord(recordId, {watched: true});
      $('briefing-play').querySelector('span').textContent = 'Replay Briefing';
    }
    renderBriefingPortrait();
  }
  if (session.mission) {
    const stream = readCString(x.openbw_mission_briefing()).trim();
    briefingActions = stream ? stream.split('\n').map(line => line.split('\t').map(Number)) : [];
    $('briefing-progress').max = Math.max(1, briefingActions.length);
    $('briefing-skip-tutorial').hidden = session.mission.id !== 'tutorial' || briefingActions[0]?.[0] !== 9;
    $('briefing-skip-tutorial').onclick = () => {
      if (session.mission.id !== 'tutorial' || !briefingActive || $('briefing-skip-tutorial').hidden) { $('briefing-state').textContent = 'Skipping is not enabled for this briefing.'; return; }
      stopNarration();
      briefingPlaying = false;
      location.replace(campaignAddress('terran01', null, true));
    };
    $('briefing-title').textContent = session.mission.title;
    const objectives = briefingActions.find(action => action[0] === 4);
    if (objectives) $('briefing-objectives').textContent = missionString(objectives[1]);
    if (objectives && !campaignDebug) campaignUI.updateRecord(recordId, {objective: $('briefing-objectives').textContent});
    briefing.oncancel = event => event.preventDefault();
    if (!session.resume) {
      briefing.hidden = false;
      briefing.showModal();
      $('briefing-play').focus();
    }
    $('briefing-pause').onclick = () => pauseBriefing(!briefingPaused);
    $('briefing-advance').onclick = () => {
      stopNarration();
      pauseBriefing(false);
      briefingTalkingUntil = 0;
      do {
        briefingClock = briefingUntil;
        const before = transcript.querySelector('div').childElementCount;
        briefingFrame(performance.now());
        if (transcript.querySelector('div').childElementCount !== before) break;
      } while (briefingPlaying);
    };
    $('briefing-play').onclick = () => {
      stopNarration();
      if (briefingPaused) pauseBriefing(false);
      ensureAudio();
      briefingPaused = false;
      $('briefing-pause').textContent = 'Pause';
      $('briefing-pause').hidden = $('briefing-advance').hidden = false;
      transcript.hidden = true;
      transcript.querySelector('div').replaceChildren();
      briefingPortraits.clear();
      showBriefingPortrait(undefined);
      briefingIndex = 0; briefingClock = 0; briefingUntil = 0; briefingLast = performance.now();
      $('briefing-progress').value = 0;
      briefingPlaying = true;
      $('briefing-state').textContent = 'Playing';
      $('briefing-text').textContent = '';
    };
    $('briefing-begin').onclick = () => {
      if (session.restarting && !confirm('Restart this mission? The existing autosave will move into the rotating history. Save a manual copy first if you want to keep it.')) return;
      stopNarration();
      if (briefingPaused) pauseBriefing(false);
      ensureAudio();
      briefingPlaying = false; briefingActive = false;
      showBriefingPortrait(undefined);
      briefing.close();
      $('mission-briefing').hidden = true;
      $('mission-hud').hidden = false;
      x.openbw_mission_begin();
      stepClock = performance.now();
      saveCurrentGame(`auto:${session.mission.id}`).catch(() => {});
    };
    $('briefing-return').onclick = returnToStartup;
  }

  let cardPointer = null, moreCommands = false, moreContext = '', classicPage = 0, classicContext = '';
  const compactCommands = createCompactCommands();
  const updateCard = () => {
    if (cardPointer !== null) return;
    const ptr = x.openbw_card();
    const text = ptr ? readCString(ptr) : '';
    const mobile = coarsePointer();
    const options = interfaceOptions.resolved;
    const strip = options.buildings === 'strip';
    const classic = classicHud.active;
    const paged = classic || options.classicTouch;
    const slots = paged ? classicHud.commandSlots : 0;
    const live = wireInput.shortcuts(text);
    const cursor = x.openbw_cursor();
    const targeting = cursor === 1 || cursor === 2 || cursor === 4;
    const useCompact = compactCommandsEnabled(options, mobile, cursor, live.context);
    const pinMove = useCompact && options.groundTap === 'attack-move' && x.openbw_touch_attack_move_available?.() === 1;
    const compact = useCompact
      ? compactCommands(live.rows.filter(row => !strip || !row.command.startsWith('advanced-menu:')), live.context, pinMove, options.workerAction, options.layouts) : null;
    const selection = compact || paged ? readCString(x.openbw_wires()).split('\n').filter(Boolean).map(row => row.split('\t')[0]).join(',') : '';
    const context = compact ? `${live.context}|${selection}|${pinMove}` : '';
    if (context !== moreContext || !compact) moreCommands = false;
    moreContext = context;
    const pageContext = paged ? `${live.context}|${selection}|${slots}` : '';
    if (pageContext !== classicContext) classicPage = 0;
    classicContext = pageContext;
    cardEl.classList.toggle('compact-card', !!compact);
    cardEl.classList.toggle('compact-more', !!compact && moreCommands);
    document.body.classList.toggle('compact-commands', !!compact);
    if (compact) {
      const columns = compact.primary.length === 4 ? 2 : 3;
      document.body.style.setProperty('--compact-columns', columns);
      document.body.style.setProperty('--compact-rows', Math.ceil(compact.primary.length / columns));
    }
    const touchCard = text + '\n' + cursor;
    document.body.classList.toggle('touch-placing', mobile && cursor === 2);
    if (mobile && touchCard !== lastTouchCard) {
      lastTouchCard = touchCard;
      const rows = text.split('\n');
      const title = rows.shift().split('\t')[0];
      const commands = rows.map(row => row.split('\t'));
      const buildMenu = title === 'Build' || title === 'Advanced Build';
      const canMove = commands.some(command => command[1] === 'Move');
      const hasDetails = commands.some(command => +command[4] || +command[5] || command[7] || command[8] || command[11]);
      wireInput.modes.update(!buildMenu && (canMove || (targeting && cursor !== 2)), !targeting && hasDetails);
      document.body.classList.toggle('touch-targeting', targeting);
    }
    if (!mobile && lastTouchCard) {
      wireInput.modes.update(false, false);
      lastTouchCard = '';
      document.body.classList.remove('touch-targeting');
    }
    document.body.classList.toggle('touch-building-menu', strip &&
      ['Build', 'Advanced Build'].includes(text.split('\n')[0].split('\t')[0]));
    const presentation = mobile + '\n' + strip + '\n' + moreCommands + '\n' + context + '\n' + pageContext + ':' + classicPage + '\n' +
      (compact ? live.rows.map(row => row.fields.join('\t')).join('\n') : '') + '\n' + text;
    if (presentation === lastCard) return;
    lastCard = presentation;
    if (!text) { cardEl.innerHTML = ''; $('classic-page').textContent = ''; lastBtnSig = null; return; }
    const lines = text.split('\n');
    if (compact) {
      const synthetic = (id, label) => ['', label, '1', '-1', '0', '0', '1', '', '', '0', id].join('\t');
      const commands = moreCommands
        ? [synthetic('ui-back', 'Back'), ...compact.secondary.map(row => row.fields.join('\t'))]
        : compact.primary.map((row, index) => row ? row.fields.join('\t') : index === compact.primary.length - 1
          ? synthetic('ui-more', 'More') : synthetic('ui-slot', ''));
      lines.splice(1, lines.length - 1, ...commands);
    }
    const buildMenu = lines[0].split('\t')[0] === 'Build';
    if (strip && buildMenu) {
      const commands = lines.slice(1);
      const ids = commands.map(command => command.split('\t')[3]);
      touchBuildOrder = touchBuildOrder.filter(id => ids.includes(id));
      for (const id of ids) if (!touchBuildOrder.includes(id)) touchBuildOrder.push(id);
      commands.sort((left, right) => touchBuildOrder.indexOf(left.split('\t')[3]) - touchBuildOrder.indexOf(right.split('\t')[3]));
      lines.splice(1, lines.length - 1, ...commands);
    } else touchBuildOrder = [];
    if (paged) {
      const page = classicCommandPage(lines.slice(1), classicPage, slots);
      classicPage = page.page;
      $('classic-page').textContent = page.pages > 1 ? `${page.page + 1}/${page.pages}` : '';
      lines.splice(1, lines.length - 1, ...page.rows);
    }
    // Title line: name \t "HP x/y" \t <second stat, e.g. Shields / Minerals — may be empty>.
    // It ticks every frame whenever the unit's HP/energy changes — e.g. a building whose HP
    // counts up during construction. Rebuilding the whole card each tick replaces the button
    // nodes, and a click needs its mousedown and mouseup on the *same* node — so a mid-build
    // rebuild between press and release silently ate the click (why "the Cancel button does
    // nothing" while its hotkey worked). Build the title and the button grid separately and
    // only touch the button DOM when the button set itself changes.
    const t0 = lines[0].split('\t');
    cardEl.classList.toggle('building-menu', t0[0] === 'Build' || t0[0] === 'Advanced Build');
    const group = mobile && selection.includes(',');
    const classicGroup = options.classicTouch && group;
    let titleHtml = classicGroup ? '' : `<span class="title">${t0[0]}</span>`;
    if (group) titleHtml += `<span class="stat">×${selection.split(',').length}</span>`;
    if (t0[1] && !classicGroup) titleHtml += `<span class="stat">${t0[1]}</span>`;
    if (t0[2] && !classicGroup) titleHtml += `<span class="stat">${t0[2]}</span>`;
    if (t0[3] && !classicGroup) titleHtml += `<span class="fx">${t0[3]}</span>`;   // status effects (blind, parasite, …)
    if (t0.length > 4 && !group) titleHtml += unitStatsMarkup(t0.slice(4), iconURL);
    const shortcutSettings = interfaceOptions.preferences.hotkeys;
    const keyHints = new Map(shortcuts.activeShortcuts(live.rows, shortcutSettings, live.visible).map(row => [row.id, row.chord]));
    const shortcutRows = shortcuts.commandShortcuts(text);
    const btnSig = classic + '\n' + mobile + '\n' + moreCommands + '\n' + JSON.stringify(shortcutSettings) + '\n' + lines.slice(1).join('\n');
    if (btnSig === lastBtnSig) {
      // Buttons unchanged: refresh only the title spans, leaving the .cmd nodes (and any
      // in-flight click on them) intact.
      cardEl.querySelector('.card-heading').innerHTML = titleHtml;
      return;
    }
    lastBtnSig = btnSig;
    const ri = getResIcons();   // mineral / gas sprite icons for the cost popup
    let html = '';
    for (let i = 1; i < lines.length; i++) {
      const f = lines[i].split('\t');   // KEY, Label, enabled(1/0), iconUnitId(-1 = none)
      if (f.length < 2) continue;
      if (f[10] === 'ui-slot') { html += '<span class="command-slot" aria-hidden="true"></span>'; continue; }
      const off = f[2] === '0' ? ' off' : '';
      const id = f.length > 3 ? parseInt(f[3], 10) : -1;
      const building = id >= 106 && id <= 173;
      const url = id >= 0 ? iconURL(id) : '';
      const ico = f[10] === 'ui-more' ? '<i class="ico" data-lucide="ellipsis"></i>'
        : f[10] === 'ui-back' || f[10] === 'ui-page-prev' ? '<i class="ico" data-lucide="arrow-left"></i>'
        : f[10] === 'ui-page-next' ? '<i class="ico" data-lucide="arrow-right"></i>'
        : mobile && f[1] === 'Confirm' ? '<i class="ico" data-lucide="check"></i>'
        : mobile && f[1] === 'Cancel' && !(options.classicTouch && url) ? '<i class="ico" data-lucide="x"></i>'
        : url ? `<img class="ico" src="${url}">` : '';
      const esc27 = f[0].charCodeAt(0) === 27;
      const dataKey = esc27 ? '&#27;' : f[0];
      const label = f[1];
      // Resource cost: tooltip on hover, and mark red when unaffordable.
      const minC = f.length > 4 ? +f[4] : 0, gasC = f.length > 5 ? +f[5] : 0;
      const poor = f.length > 6 && f[6] === '0' ? ' poor' : '';
      // Immediate cost popup shown on hover (native title tooltips are too slow to notice),
      // fronting each amount with the same delivery sprite used in the resource HUD.
      const mIco = ri[0] ? `<img class="cico" src="${ri[0]}">` : '';
      const gIco = ri[1] ? `<img class="cico" src="${ri[1]}">` : '';
      const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      // Popup on hover: description, missing prerequisite and price, including unavailable commands.
      const desc = f.length > 8 ? f[8] : '';
      const costInner = (minC || gasC)
        ? `<b class="m">${mIco}${minC}</b>${gasC ? ` <b class="g">${gIco}${gasC}</b>` : ''}`
        : '';
      const req = f.length > 7 ? f[7] : '';
      const blocked = off ? f[11] || (req ? `Requires ${req}` : '') : '';
      const requirement = blocked ? `<div class="d">${esc(blocked)}</div>` : '';
      // Light up the button matching the unit's current order (Move while moving, etc.).
      const active = f.length > 9 && f[9] === '1' ? ' active' : '';
      // Wrap the label in one span so the flex `gap` on .cmd spaces only the icon from
      // the label — not the highlighted <b> from the rest of the word ("B uild").
      const bindingID = shortcutRows.find(row => row.command === f[10])?.id;
      const hint = keyHints.get(bindingID);
      const { index, badge: badgeText } = shortcuts.commandHint(label, hint, f[10]);
      const labelHTML = index < 0 ? esc(label)
        : `${esc(label.slice(0, index))}<b class="shortcut-character">${esc(label[index])}</b>${esc(label.slice(index + 1))}`;
      const popupLabel = classic ? `${labelHTML}${badgeText ? ` (${esc(badgeText)})` : ''}` : esc(label);
      const popup = (paged || desc || costInner || requirement)
        ? `<span class="cost"><div class="d">${popupLabel}</div>${desc ? `<div class="d">${esc(desc)}</div>` : ''}${requirement}${costInner ? `<div>${costInner}</div>` : ''}</span>`
        : '';
      const badge = badgeText ? `<span class="shortcut-hint">${esc(badgeText)}</span>` : '';
      html += `<button type="button" class="cmd${off}${poor}${active}" data-key="${dataKey}" data-command="${esc(f[10] || '')}" data-building="${building}" aria-label="${esc(label)}" aria-disabled="${!!off}" aria-description="${esc(blocked)}" aria-expanded="false">${ico}<span class="lbl">${labelHTML}</span><span class="touch-cost">${costInner}</span>${popup}${badge}</button>`;
    }
    const scrollLeft = cardEl.querySelector('.command-grid')?.scrollLeft || 0;
    wireInput.tips.clearWithin(cardEl);
    cardEl.innerHTML = `<div class="card-heading">${titleHtml}</div><div class="command-grid">${html}</div>`;
    if (mobile || classic) renderIcons(cardEl);
    if (mobile) touchUI.layoutBuildings();
    wireInput.refreshVirtualHover();
    if (strip && buildMenu) cardEl.querySelector('.command-grid').scrollLeft = scrollLeft;
    wireInput.updateHUDPlacement();
  };
  let previousResolution = interfaceOptions.resolved.resolution;
  interfaceOptions.subscribe(options => {
    classicHud.apply();
    if (options.resolution !== previousResolution) {
      previousResolution = options.resolution;
      const w = x.openbw_framebuffer_width(), h = x.openbw_view_height();
      wireInput.resize();
      x.openbw_pan(Math.round((w - x.openbw_framebuffer_width()) / 2), Math.round((h - x.openbw_view_height()) / 2));
    }
    gameMenu.refresh();
    applyCommandPresentation();
    wireInput.syncTouchControls();
    wireInput.updateMinimap();
    lastCard = ''; lastBtnSig = null; lastTouchCard = '';
    updateCard();
    updateShortcutHelp();
  });
  function updateShortcutHelp() {
    settingsBtn.title = 'Settings' + (shortcutHint('ui:settings') ? ` (${shortcutHint('ui:settings')})` : '');
    applyPause();
    applyMute();
    updateFullscreenButton();
    $('shortcut-help').textContent = ['global:cancel', 'selection:next', 'selection:alert', 'ui:pause', 'ui:settings', 'ui:objectives']
      .map(id => `${shortcuts.GLOBAL_SHORTCUTS.find(entry => entry.id === id).label}: ${shortcutHint(id) || 'Unbound'}`).join(' · ');
  }
  updateShortcutHelp();
  const playTools = createPlayTools(x, interfaceOptions, wireInput.shortcutError, index => {
    x.openbw_key(1, 48 + index, 0);
    x.openbw_key(0, 48 + index, 0);
  }, session.mission ? 16 : 24, {read: readCString, iconURL, solo: !link && !session.spectate,
    interactive: () => !gameMenu.isOpen && !interfaceOptions.open && !briefingActive && !recovering && !gameOverShown});
  wireInput.uiAction = id => {
    if (playTools.action(id)) return true;
    if (id === 'global:cancel') {
      if (gameMenu.isOpen) { gameMenu.back(); return true; }
      if (moreCommands) { moreCommands = false; lastCard = ''; updateCard(); return true; }
      return false;
    }
    if (id === 'ui:pause') { if (!link) pauseBtn.click(); }
    else if (id === 'ui:quick-save' || id === 'ui:quick-load') $(id.slice(3)).click();
    else if (id === 'ui:settings') settingsBtn.click();
    else if (id === 'ui:sound') muteBtn.click();
    else if (id === 'ui:fullscreen') toggleFullscreen();
    else if (id === 'ui:zoom-in') $('touch-zoom-in').click();
    else if (id === 'ui:zoom-out') $('touch-zoom-out').click();
    else if (id === 'ui:chat') { wireInput.capture.release(); chatInput.style.display = 'block'; chatInput.focus(); }
    else if (id === 'ui:objectives' && session.mission) {
      if (interfaceOptions.preferences.objectives === 'menu') {
        gameMenu.show('objectives');
      } else $('mission-objectives').open = !$('mission-objectives').open;
    }
    return true;
  };

  cardEl.addEventListener('pointerdown', event => {
    cardPointer = event.pointerId;
    buildPointerX = event.clientX;
    buildDragged = false;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    window.addEventListener(type, event => {
      if (cardPointer === event.pointerId) cardPointer = null;
    }, { capture: true });
  }
  cardEl.addEventListener('pointermove', event => {
    if (coarsePointer() && cardEl.classList.contains('building-menu') && Math.abs(event.clientX - buildPointerX) > 8)
      buildDragged = true;
  });
  cardEl.addEventListener('pointercancel', () => { buildDragged = true; });

  // Clicking a card button does the same as pressing its key (shift-click queues).
  // Grayed buttons still dispatch — the sim decides (a spell blocked on energy raises the
  // "Not enough energy" toast; other unavailable commands are simply consumed).
  cardEl.addEventListener('click', (e) => {
    const cmd = e.target.closest('.cmd');
    if (!cmd) return;
    if (cmd.dataset.command === 'ui-page-prev' || cmd.dataset.command === 'ui-page-next') {
      if (cmd.getAttribute('aria-disabled') === 'true') return;
      classicPage += cmd.dataset.command === 'ui-page-next' ? 1 : -1;
      lastCard = ''; lastBtnSig = null;
      updateCard();
      return;
    }
    if (cmd.dataset.command === 'ui-more' || cmd.dataset.command === 'ui-back') {
      moreCommands = cmd.dataset.command === 'ui-more';
      lastCard = ''; lastBtnSig = null;
      updateCard();
      const focus = cardEl.querySelector(`[data-command="${moreCommands ? 'ui-back' : 'ui-more'}"]`);
      focus?.focus({ preventScroll: true });
      return;
    }
    if (coarsePointer() && cardEl.classList.contains('building-menu') && buildDragged && e.detail > 0) return;
    if (cmd.dataset.command.startsWith('back:')) wireInput.modes.reset();
    if (coarsePointer() && wireInput.modes.inspect) {
      const expanded = !cmd.classList.contains('inspect');
      for (const command of cardEl.querySelectorAll('.cmd')) {
        command.classList.toggle('inspect', expanded && command === cmd);
        command.setAttribute('aria-expanded', String(expanded && command === cmd));
      }
      return;
    }
    const id = cmd.dataset.command;
    if (!id) return;
    moreCommands = false;
    lastCard = '';
    const queued = e.shiftKey || (coarsePointer() && wireInput.modes.queue);
    x.openbw_key(queued ? 1 : 0, 0, 225);
    if (shortcuts.activateCommand(x, id) < 0) {
      wireInput.shortcutError('Selected command is no longer available.');
    }
    wireInput.restoreModifiers();
    x.openbw_render(performance.now());
  });

  // Group wireframes: one 32x32 tile per selected unit when 2+ are selected (BW's
  // multi-selection row). openbw_wires() lists "id\tname\thp\tmax\tstate" per unit; the
  // canvases are rebuilt only when ids or damage states change (a rebuild between mousedown
  // and mouseup eats the click — same lesson as the command card), while the HP tooltips
  // update in place every tick.
  const wiresEl = $('wires');
  let lastWireSig = '', lastWireText, wireTap;
  function flushWireTap() {
    if (!wireTap) return;
    const {timer, tile, id} = wireTap;
    clearTimeout(timer);
    wireTap = null;
    if (tile.isConnected && !gameMenu.isOpen && !interfaceOptions.open) x.openbw_select_wire(id, 0, 0);
  }
  window.addEventListener('pointerdown', event => {
    if (wireTap && !wiresEl.contains(event.target)) flushWireTap();
  }, true);
  window.addEventListener('keydown', flushWireTap, true);
  const updateWires = () => {
    if (!x.openbw_wires) return;   // stale wasm module mid-dev: degrade, don't kill the loop
    const t = readCString(x.openbw_wires());
    if (t === lastWireText) return;
    lastWireText = t;
    // 64 = single selection's big wireframe, 32 = group tiles. Feature-detected: three wasm
    // modules share this JS, and an older module mid-dev must degrade, not kill the loop.
    const box = x.openbw_wire_box ? x.openbw_wire_box() : 32;
    const rows = t ? t.trim().split('\n').map((l) => l.split('\t')) : [];
    const sig = box + '|' + rows.map((r) => r[0] + ':' + r[4]).join(',');
    const hp = rows.reduce((sum,r) => sum + Number(r[2]), 0);
    const max = rows.reduce((sum,r) => sum + Number(r[3]), 0);
    wiresEl.ariaLabel = `${rows.length} selected · ${hp}/${max} HP`;
    wiresEl.dataset.health = max ? `${Math.round(100 * hp / max)}%` : '';
    cardEl.style.setProperty('--group-health', `"${wiresEl.dataset.health}"`);
    if (sig !== lastWireSig) {
      lastWireSig = sig;
      const previousCount = wiresEl.childElementCount;
      wiresEl.innerHTML = '';
      rows.forEach((r, i) => {
        const ptr = x.openbw_wire_rgba(i);
        if (!ptr) return;
        const c = document.createElement('canvas');
        c.width = box; c.height = box;
        const g = c.getContext('2d');
        const img = g.createImageData(box, box);
        img.data.set(new Uint8Array(memory.buffer, ptr, box * box * 4));
        g.putImageData(img, 0, 0);
        // Big single frame displays 1:1 (64px): its 1px lines decimate badly below native
        // size under pixelated scaling. Group tiles get a slight upscale.
        c.style.width = c.style.height = (box === 64 ? 64 : 38) + 'px';
        if (box === 64) c.className = 'big';   // padded background around the single big frame
        c.dataset.id = r[0];
        c.dataset.name = r[1];
        c.tabIndex = 0;
        c.setAttribute('role', 'button');
        c.onkeydown = e => {
          if (['Enter',' '].includes(e.key)) { e.preventDefault(); c.click(); }
        };
        let down, moved;
        c.onpointerdown = e => {
          down = {x:e.clientX, y:e.clientY, time:performance.now(), touch:e.pointerType === 'touch'};
          moved = false;
        };
        c.onpointermove = e => {
          if (down && Math.hypot(down.x-e.clientX,down.y-e.clientY) > 10) moved = true;
        };
        c.oncontextmenu = e => { if (coarsePointer()) e.preventDefault(); };
        c.onclick = e => {
          if (e.detail && down?.touch && x.openbw_select_wire) {
            if (moved) return;
            const id = +c.dataset.id;
            const same = wireTap?.id === id;
            if (wireTap) clearTimeout(wireTap.timer);
            wireTap = null;
            if (performance.now() - down.time >= interfaceOptions.resolved.holdMs) x.openbw_select_wire(id, 1, 0);
            else if (rows.length === 1) x.openbw_center_selection();
            else if (same) x.openbw_select_wire(id, 0, 1);
            else wireTap = {id, tile: c, timer: setTimeout(flushWireTap, 245)};
            return;
          }
          if (x.openbw_select_wire) x.openbw_select_wire(+c.dataset.id, e.shiftKey, e.ctrlKey || e.metaKey);
          else x.openbw_debug_select(+c.dataset.id, 0);
        };
        wiresEl.appendChild(c);
      });
      if (interfaceOptions.resolved.classicTouch && previousCount !== wiresEl.childElementCount)
        wireInput.updateTouchConsole();
    }
    // tooltips track HP without touching the canvas nodes
    const kids = wiresEl.children;
    for (let i = 0; i < rows.length && i < kids.length; i++) {
      const title = `${rows[i][1]} — HP ${rows[i][2]}/${rows[i][3]}`;
      if (kids[i].title === title) continue;
      kids[i].title = kids[i].ariaLabel = title;
      kids[i].style.setProperty('--hp', `${Math.min(100, 100 * Number(rows[i][2]) / Math.max(1, Number(rows[i][3])))}%`);
    }
  };

  // Producer status: "<progress%>\t<name(training)>\t<queued>…". The progress ticks
  // every frame, so only rebuild the chips when the item list changes and just move the
  // bar otherwise — rebuilding the whole thing each frame flickers and eats clicks.
  const statusEl = $('status');
  let lastStatusKey = null, statusBar = null, statusPercent = null, lastBarPct = -1;
  const BAR_W = 61;   // internal width; quantised the same way the wasm renderer expects
  const updateStatus = () => {
    const ptr = x.openbw_status();
    const text = ptr ? readCString(ptr) : '';
    const p = text ? text.split('\t') : [];
    const key = p.slice(1).join('\t');   // the chips (names), independent of progress
    if (key !== lastStatusKey) {
      lastStatusKey = key;
      statusBar = null; statusPercent = null; lastBarPct = -1;
      wireInput.tips.clearWithin(statusEl);
      statusEl.replaceChildren();
      if (!text) return;
      for (let i = 1; i < p.length; i++) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `q${i === 1 ? ' cur' : ''}`;
        item.dataset.slot = String(i - 1);
        item.ariaLabel = item.title = `Cancel ${p[i]} (position ${i})`;
        const name = document.createElement('span');
        name.textContent = p[i];
        item.append(name);
        if (i === 1) {
          statusPercent = document.createElement('span');
          statusPercent.className = 'status-pct';
          statusBar = document.createElement('canvas');
          statusBar.className = 'bar';
          statusBar.setAttribute('role', 'progressbar');
          statusBar.setAttribute('aria-label', `${p[i]} progress`);
          statusBar.setAttribute('aria-valuemin', '0');
          statusBar.setAttribute('aria-valuemax', '100');
          item.append(statusPercent, statusBar);
        }
        statusEl.append(item);
      }
    }
    if (statusBar) {
      const pct = Math.max(0, Math.min(100, parseInt(p[0], 10) || 0));
      if (pct === lastBarPct) return;
      lastBarPct = pct;
      statusPercent.textContent = `${pct}%`;
      statusBar.setAttribute('aria-valuenow', String(pct));
      const bp = x.openbw_progress_bar(pct, BAR_W);
      const w = x.openbw_progress_bar_w(), h = x.openbw_progress_bar_h();
      if (!bp || !w || !h) return;
      if (statusBar.width !== w || statusBar.height !== h) { statusBar.width = w; statusBar.height = h; }
      const bctx = statusBar.getContext('2d');
      const img = bctx.createImageData(w, h);
      img.data.set(new Uint8Array(memory.buffer, bp, w * h * 4));
      bctx.putImageData(img, 0, 0);
    }
  };
  statusEl.addEventListener('click', (e) => {
    if (e.button !== 0) return;
    const q = e.target.closest('.q');
    if (q && q.dataset.slot !== undefined) x.openbw_cancel(+q.dataset.slot);
  });

  // Resource HUD: "minerals\tgas\tsupply_used\tsupply_max".
  const resEl = $('resources');
  let lastRes = '';
  // The mineral/gas icons are the sprites a worker carries when delivering — a blue
  // mineral chunk and a green gas container (per race). They never change, so build
  // the data URLs once (after the game is up, so the palette is loaded).
  const resIconURL = (which) => {
    const ptr = x.openbw_res_icon(which), w = x.openbw_icon_w(), h = x.openbw_icon_h();
    if (!ptr || !w || !h) return '';
    iconCanvas.width = w; iconCanvas.height = h;
    const img = ictx.createImageData(w, h);
    img.data.set(new Uint8Array(memory.buffer, ptr, w * h * 4));
    ictx.putImageData(img, 0, 0);
    return iconCanvas.toDataURL();
  };
  // [0]=mineral chunk, [1]=gas container, [2]=supply provider. Cached once the palette
  // is loaded; shared by the HUD and the command-card cost popup.
  let resIcons = null;
  const getResIcons = () => {
    if (resIcons) return resIcons;
    const r = [resIconURL(0), resIconURL(1), resIconURL(2)];
    if (r[0] && r[1] && r[2]) resIcons = r;
    return r;
  };
  const updateResources = () => {
    const ptr = x.openbw_resources();
    const text = ptr ? readCString(ptr) : '';
    if (text === lastRes) return;
    lastRes = text;
    if (!text) { resEl.innerHTML = ''; return; }
    const ri = getResIcons();
    const [min, gas, used, max] = text.split('\t');
    const cap = (+used >= +max) ? ' cap' : '';
    const ico = (u, cls) => u ? `<img class="rico" src="${u}">` : `<span class="dot ${cls}"></span>`;
    resEl.innerHTML =
      `<span class="r min">${ico(ri[0], 'min')}${min}</span>` +
      `<span class="r gas">${ico(ri[1], 'gas')}${gas}</span>` +
      `<span class="r sup">${ico(ri[2], 'sup')}<span class="${cap}">${used}/${max}</span></span>`;
    interfaceOptions.refreshHUD();
  };

  // Blocked-command toast: openbw_error() returns "seq\tmessage"; flash the message
  // whenever seq changes (e.g. "Not enough minerals" when a build is unaffordable).
  const toastEl = $('toast');
  let lastErrSeq = -1, toastTimer = 0;
  const updateError = () => {
    const ptr = x.openbw_error();
    const text = ptr ? readCString(ptr) : '';
    if (!text) return;
    const tab = text.indexOf('\t');
    const seq = +text.slice(0, tab), msg = text.slice(tab + 1);
    if (seq === lastErrSeq) return;
    lastErrSeq = seq;
    if (!msg) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), Number(interfaceOptions.resolved.notificationTime));
  };

  // System message log (eliminations…): openbw_messages() is a newline-separated list the
  // sim ages out, so re-render only when it changes. textContent keeps it injection-safe.
  const msgEl = $('messages');
  let lastMsgText = null;
  const updateMessages = () => {
    const ptr = x.openbw_messages();
    const text = ptr ? readCString(ptr) : '';
    if (text === lastMsgText) return;
    lastMsgText = text;
    msgEl.textContent = '';
    if (!text) return;
    for (const line of text.split('\n')) {
      const d = document.createElement('div');
      d.className = 'msg';
      d.textContent = line;
      msgEl.appendChild(d);
    }
  };

  let iw = 0, ih = 0, image = null;
  // The engine draws the original BW cursor (animated arrow, hover circles, targeting
  // crosshairs, edge-scroll arrows) into the frame itself — hide the OS cursor over the
  // canvas so the two never show at once. This is also what pointer lock needs.
  const updateCursor = () => {
    if (canvas.style.cursor !== 'none') canvas.style.cursor = 'none';
  };

  // Native-resolution cursor overlay: the engine rasterizes the current BW cursor
  // frame (RGBA, hotspot = box centre) and we draw it in a fixed-size element above
  // everything — constant size at any zoom, and visible over the DOM HUD under
  // pointer lock. Null RGBA (cursor parked / assets missing) hides it, which also
  // covers hovering the HUD unlocked: the canvas mouseleave parks the engine cursor.
  let curCanvas = null, curCtx = null, curImg = null, curBox = 0;
  if (x.openbw_cursor_rgba) {
    curBox = x.openbw_cursor_box();
    curCanvas = document.createElement('canvas');
    curCanvas.width = curBox; curCanvas.height = curBox;
    curCanvas.style.cssText = 'position:fixed;left:0;top:0;width:' + curBox + 'px;height:' + curBox +
      'px;pointer-events:none;z-index:1000;image-rendering:pixelated;display:none';
    document.body.appendChild(curCanvas);
    curCtx = curCanvas.getContext('2d');
    curImg = curCtx.createImageData(curBox, curBox);
  }
  const updateCursorOverlay = () => {
    if (!curCanvas) return;
    const [px, py] = wireInput.cursorPos();
    const r = canvas.getBoundingClientRect();
    const cx = r.left + px * r.width / canvas.width, cy = r.top + py * r.height / canvas.height;
    // A captured selection drag keeps its world cursor clamped beneath the console.
    // Over the HUD, use the UI cursor unless scrolling or pointer lock needs the overlay.
    if (interfaceOptions.resolved.classic && document.pointerLockElement !== canvas &&
        !document.body.classList.contains('classic-edge-scroll') && document.elementFromPoint(cx, cy) !== canvas) {
      curCanvas.style.display = 'none';
      return;
    }
    const ptr = x.openbw_cursor_rgba();
    if (!ptr) { curCanvas.style.display = 'none'; return; }
    curImg.data.set(new Uint8Array(memory.buffer, ptr, curBox * curBox * 4));
    curCtx.putImageData(curImg, 0, 0);
    curCanvas.style.transform = 'translate(' + (cx - curBox / 2) + 'px,' + (cy - curBox / 2) + 'px)';
    curCanvas.style.display = 'block';
  };

  wireInput.edgeScrollBlocked = () => document.hidden || !document.hasFocus() ||
    !document.body.classList.contains('playing') || gameMenu.isOpen || interfaceOptions.open ||
    briefingActive || recovering || over || sessionFailed || classicHud.minimapPanning ||
    document.activeElement === chatInput || (wireInput.touch && x.openbw_cursor() === 2);

  let nextPresentation = 0;
  function renderFrame() {
    const start = performance.now();
    if (briefingActive) {
      briefingFrame(performance.now());
      // The last canvas image remains visible under the translucent dialog.
      if (image && iw === x.openbw_framebuffer_width() && ih === x.openbw_framebuffer_height()) {
        requestAnimationFrame(frame);
        return;
      }
    }
    const preferredLimit = Number(interfaceOptions.resolved.frameLimit);
    const limit = interfaceOptions.open && paused ? Math.min(preferredLimit || 15, 15) : preferredLimit;
    if (limit && !briefingActive && start < nextPresentation - 0.8) {
      updateCursorOverlay();
      requestAnimationFrame(frame);
      return;
    }
    nextPresentation = limit ? Math.max(nextPresentation + 1000 / limit, start + 500 / limit) : start;
    wireInput.updateEdgeScrolling();
    touchUI.beforeRender();
    x.openbw_render(start);
    const w = x.openbw_framebuffer_width(), h = x.openbw_framebuffer_height(), ptr = x.openbw_framebuffer();
    if (w && h && ptr) {
      if (w !== iw || h !== ih) { iw = w; ih = h; canvas.width = w; canvas.height = h; image = null; }
      // A WebAssembly memory growth detaches the previous view.
      if (!image || image.data.buffer !== memory.buffer || image.data.byteOffset !== ptr)
        image = new ImageData(new Uint8ClampedArray(memory.buffer, ptr, w * h * 4), w, h);
      ctx.putImageData(image, 0, 0);
    }
    if (briefingActive) { requestAnimationFrame(frame); return; }
    updateCard();
    updateWires();
    touchUI.frame(start, x.openbw_cursor());
    updateStatus();
    updateResources();
    if (!briefingActive) classicHud.render(localOrder);
    updateError();
    updateMessages();
    updateCursor();
    updateCursorOverlay();
    updateMissionHud();
    wireInput.refreshLayout();
    playTools.frame(start);
    requestAnimationFrame(frame);
  }
  function frame() {
    if (sessionFailed) return;
    try { renderFrame(); } catch (error) { failSession(error); }
  }
  let feedbackTimer;
  function saveFeedback(text, kind = 'success') {
    $('save-status').textContent = text;
    const disk = $('autosave-disk');
    for (const animation of disk.getAnimations()) animation.cancel();
    if (kind === 'autosave') {
      if (!document.hidden && interfaceOptions.resolved.saveIndicator !== 'quiet') {
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        disk.animate({ opacity: reduced ? [1, 1] : [0, 1, 1, 0] },
          { duration: reduced ? 1400 : 560, iterations: reduced ? 1 : 2, easing: 'ease-in-out' });
      }
      return;
    }
    const feedback = $('save-feedback');
    feedback.textContent = text;
    feedback.classList.toggle('error', kind === 'error');
    feedback.hidden = false;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { feedback.hidden = true; }, kind === 'error' ? 8000 : Number(interfaceOptions.resolved.notificationTime));
  }
  let lastAutoTick = -1, autoRevision = session.autoRevision;
  const preview = document.createElement('canvas');
  preview.width = 144; preview.height = 84;
  async function saveCurrentGame(key, expectedSavedAt) {
    if (!session.mission || campaignDebug || briefingActive || recovering || over || sessionFailed || x.openbw_outcome()) return;
    const automatic = key.startsWith('auto:');
    if (automatic && missionTicks === lastAutoTick) return true;
    const camera = readCString(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const selection = readCString(x.openbw_wires()).trim().split('\n').filter(Boolean).map(line => Number(line.split('\t')[0]));
    const payload = {
      ...saveCompatibility, title: session.mission.title, ticks: missionTicks, frame: x.openbw_frame(), checksum: x.openbw_checksum() >>> 0, savedAt: Date.now(),
      ...(key.startsWith('slot:') && $('save-name').value.trim() ? { name: $('save-name').value.trim() } : {}),
      turns: missionTurns.map(turn => ({ tick: turn.tick, bytes: turn.bytes.slice() })),
      view: { camera: camera ? [Math.max(0, Number(camera[1])), Math.max(0, Number(camera[2]))] : [0, 0], selection },
      caption: { text: $('mission-caption-text').textContent, speaker: $('mission-caption-speaker').textContent, remaining: $('mission-caption').hidden ? 0 : Math.max(0, captionUntil - missionTicks) },
    };
    try {
      const storage = await campaignSaves();
      let thumbnail = '';
      try {
        preview.getContext('2d').drawImage(canvas, 0, 0, preview.width, preview.height);
        thumbnail = preview.toDataURL('image/jpeg', .65);
      } catch (error) { console.warn('Saving without a thumbnail', error); }
      await storage.writeCampaignSave(key, storage.sealCampaignSave(payload), automatic ? autoRevision : expectedSavedAt, thumbnail);
      if (automatic) {
        lastAutoTick = payload.ticks;
        autoRevision = payload.savedAt;
      }
      const label = automatic ? 'Autosaved' : key.startsWith('quick:') ? 'Quick saved' : `Saved to slot ${key.split(':')[1]}`;
      saveFeedback(`${label} at ${new Date(payload.savedAt).toLocaleTimeString()}`, automatic ? 'autosave' : 'success');
      return true;
    } catch (error) {
      saveFeedback(`Save failed: ${error.message}`, 'error');
      throw error;
    }
  }
  if (session.mission && !campaignDebug) {
    $('campaign-save-controls').hidden = false;
    $('menu-save').hidden = false;
    const saveButton = $('save-game');
    const quickKey = `quick:${session.mission.id}`;
    $('quick-save').onclick = async () => {
      $('quick-save').disabled = true;
      try {
        if (!await saveCurrentGame(quickKey)) saveFeedback('Quick save unavailable.', 'error');
      } catch (error) { console.warn('Quick save failed', error); }
      finally { $('quick-save').disabled = false; }
    };
    $('quick-load').onclick = async () => {
      try {
        const saved = await (await campaignSaves()).readCampaignSave(quickKey);
        if (!saved) return saveFeedback('No quick save for this mission.', 'error');
        if (confirm(`Load quick save from ${new Date(saved.savedAt).toLocaleTimeString()}?`))
          location.replace(campaignAddress(session.mission.id, quickKey));
      } catch (error) { saveFeedback(`Quick load failed: ${error.message}`, 'error'); }
    };
    saveButton.onclick = async () => {
      const key = $('save-slot').value;
      saveButton.disabled = true;
      $('save-slot').disabled = true;
      try {
        const storage = await campaignSaves();
        const existing = (await storage.listCampaignSaves()).find(slot => slot.key === key);
        if (existing && !confirm(`Replace ${existing.title} from ${new Date(existing.savedAt).toLocaleString()} in slot ${key.split(':')[1]}?`)) return;
        $('save-status').textContent = 'Saving…';
        if (!await saveCurrentGame(key, existing?.savedAt ?? null)) saveFeedback('Cannot save at this point in the mission.', 'error');
      } catch (error) {
        saveFeedback(`Save failed: ${error.message}`, 'error');
      } finally {
        saveButton.disabled = false;
        $('save-slot').disabled = false;
      }
    };
    $('campaign-menu').onclick = async () => {
      try {
        if (!over && !briefingActive && !await saveCurrentGame(`auto:${session.mission.id}`)) return;
        toMainMenu();
      } catch (error) {
        if (confirm(`${error.message}\nLeave without saving?`)) toMainMenu();
      }
    };
    if (session.resume) {
      x.openbw_set_paused(1);
      const saved = session.resume;
      $('overlay').style.display = 'grid';
      $('controls').style.display = 'none';
      $('mission-briefing').hidden = true;
      briefingActive = false;
      briefingPlaying = false;
      try {
        x.openbw_mission_begin();
        stopNarration();
        let turn = 0;
        while (missionTicks < saved.ticks) {
          session.signal?.throwIfAborted();
          const until = performance.now() + 16;
          do {
            while (saved.turns[turn]?.tick === missionTicks) {
              const command = saved.turns[turn++];
              const input = x.openbw_in_ptr(command.bytes.length);
              new Uint8Array(memory.buffer).set(command.bytes, input);
              x.openbw_apply(mySlot, command.bytes.length);
            }
            x.openbw_step();
            missionTicks++;
            consumeMissionEvents();
            if (x.openbw_outcome()) throw new Error('Saved game reached an unexpected mission outcome.');
          } while (missionTicks < saved.ticks && performance.now() < until);
          const progress = missionTicks / Math.max(1, saved.ticks);
          setMsg(updatedEngine ? 'Verifying save on the updated engine…' : `Restoring ${session.mission.title}…`);
          setBar(progress);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        session.signal?.throwIfAborted();
        recoveryStorage.verifyCampaignReplay(saved, x.openbw_frame(), x.openbw_checksum(), turn);
      } catch (error) {
        if (updatedEngine && error.name !== 'AbortError') throw new Error('Save verification failed on this engine build. The original build is needed to resume.', { cause: error });
        throw error;
      }
      for (const command of saved.turns) missionTurns.push({ tick: command.tick, bytes: command.bytes.slice() });
      lockstep.frame = saved.ticks;
      lockstep.nextLocalFrame = saved.ticks;
      x.openbw_render(performance.now());
      const camera = readCString(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
      if (camera) x.openbw_pan(saved.view.camera[0] - Number(camera[1]), saved.view.camera[1] - Number(camera[2]));
      for (let index = 0; index < saved.view.selection.length; index++) x.openbw_debug_select(saved.view.selection[index], index ? 1 : 0);
      if (saved.caption?.remaining) {
        $('mission-caption-text').textContent = saved.caption.text;
        $('mission-caption-speaker').textContent = saved.caption.speaker;
        $('mission-caption').hidden = false;
        captionUntil = missionTicks + saved.caption.remaining;
      }
      recovering = false;
      paused = true;
      x.openbw_set_paused(1);
      applyPause();
      $('mission-hud').hidden = false;
      $('overlay').style.display = 'none';
      saveFeedback(updatedEngine ? 'Saved game verified and restored on the updated engine.' : 'Saved game restored.');
      stepClock = performance.now();
      stepTimer = setTimeout(stepLoop, stepMs);
    }
    const autosave = () => saveCurrentGame(`auto:${session.mission.id}`).catch(error => console.warn('Autosave failed', error));
    const saveTimer = setInterval(autosave, 15000);
    saveBeforeLeave = () => { if (!document.hidden) autosave(); };
    document.addEventListener('visibilitychange', () => { if (document.hidden) autosave(); });
    addEventListener('pagehide', () => clearInterval(saveTimer), { once: true });
    pauseBtn.addEventListener('click', () => { if (paused) autosave(); });
    const address = new URL(location.href);
    address.searchParams.delete('fresh');
    address.searchParams.delete('resume');
    history.replaceState(null, '', address);
  }
  touchUI.syncWake();
  if (briefingActive && !session.resume) {
    const mode = interfaceOptions.resolved.briefingStart;
    if (mode === 'skip' && !session.restarting && !campaignDebug && campaignUI.missionRecord(recordId).watched)
      $('briefing-begin').click();
    else if (mode === 'play') $('briefing-play').click();
  }
  requestAnimationFrame(frame);
}

// Bot vs Bot (spectate). Two bot MODULES are two independent BWAPI singletons, so we run
// two deterministic sim replicas: each frame we tick each bot on its OWN replica, then
// apply BOTH bots' commands to BOTH replicas and step them. Identical sim + identical
// command stream => bit-identical (asserted via openbw_checksum). Replica A is rendered
// with fog off (spectator); replica B just produces its bot's orders. Human input is
// camera-only — a stray command to one replica alone would desync them.
// Map choice applies to both single-player and multiplayer, so it lives outside the
// multiplayer panel.
const mapSelect = $('map-select');

// The title doubles as a way back to a clean URL. An invite link leaves #i=... in the
// address bar, so a joiner who reloads re-enters the join flow with the *old* code —
// clicking here drops the fragment and query and forces a genuine reload (dropping a
// fragment alone is a same-document navigation, which would keep the stale page state).
{
  const bare = location.origin + location.pathname;
  const home = $('home');
  home.href = bare;
  home.addEventListener('click', (e) => {
    e.preventDefault();
    if (location.href !== bare) location.replace(bare);
    location.reload();
  });
}

// Solo lobby: pick your race and, for each other start location on the map, an
// opponent — ZZZKBot (Zerg) or None. (One bot for now; the rest are empty.) The
// slot rows rebuild when the map changes, since the map decides how many there are.
$('controls').style.display = 'block';
$('loading').hidden = true;

const YOU_RACES = [[1, 'Terran'], [0, 'Zerg'], [2, 'Protoss'], [-1, 'Random']];   // value = race_t, -1 = random
// Computer opponents: dropdown value -> which wasm module + which race it plays.
// race_t: Zerg 0, Terran 1, Protoss 2. McRave is multi-race (one module per race).
const OPPONENTS = {
  zzzk:       { label: 'ZZZKBot (Zerg)',    module: 'openbw-bot.wasm',    race: 0 },
  'mcrave-p': { label: 'McRave (Protoss)',  module: 'openbw-mcrave.wasm', race: 2 },
  'mcrave-t': { label: 'McRave (Terran)',   module: 'openbw-mcrave.wasm', race: 1 },
  'mcrave-z': { label: 'McRave (Zerg)',     module: 'openbw-mcrave.wasm', race: 0 },
};
const slotsBox = $('slots');
const curMap = () => MAPS.find((m) => m.file === mapSelect.value) || MAPS[0];
const setupKey = 'openbw-sandbox-setup';
function sandboxAddress(action) {
  const address = new URL(location.pathname, location.origin);
  address.searchParams.set('campaign', '0');
  if (action) address.searchParams.set(action, '1');
  if (new URLSearchParams(location.search).get('viewport-debug') === '1') address.searchParams.set('viewport-debug', '1');
  return address;
}
for (const map of MAPS) mapSelect.add(new Option(map.name, map.file));

function renderMapInfo() {
  const m = curMap();
  $('map-preview').hidden = true;
  $('solo-position').replaceChildren(new Option('Random', ''));
  const colors = ['Red', 'Blue', 'Teal', 'Purple', 'Orange', 'Brown', 'White', 'Yellow'];
  for (let i = 0; i < m.starts; i++) $('solo-position').add(new Option(`Slot ${i+1} · ${colors[i]}`, String(i)));
  $('map-info').textContent = `${m.w}×${m.h} · ${m.tileset} · ${m.starts} players · ${m.file === MAP_LOCAL ? 'Bundled map' : 'Online map'}`;
}
function updateHint() {
  const solo = !$('spectate').checked && slotsBox._opps.every(s => s.value === 'none');
  $('practice-resources').disabled = $('practice-reveal').disabled = !solo;
  $('solo-position').disabled = $('spectate').checked;
  $('load-map').disabled = $('spectate').checked;
  if ($('spectate').checked) { $('lobby-hint').textContent = 'Watch two bots play.'; return; }
  const anyBot = slotsBox._opps.some((s) => s.value !== 'none');
  $('lobby-hint').textContent = anyBot ? '' : 'No opponent — sandbox mode (no win or loss).';
}
// (Re)build the You + opponent rows for the current map's start-location count. When
// spectating, slot 0 ("You") becomes a second bot picker.
function buildSlots() {
  const m = curMap();
  const spectate = $('spectate').checked;
  slotsBox.innerHTML = '';
  const you = document.createElement('select');   // slot 0: You, or Bot 1 when spectating
  if (spectate) { for (const [val, o] of Object.entries(OPPONENTS)) you.add(new Option(o.label, val)); you.value = 'zzzk'; }
  else { for (const [v, name] of YOU_RACES) you.add(new Option(name, v)); you.value = '1'; }
  const youLbl = document.createElement('label'); youLbl.className = 'lbl you'; youLbl.textContent = spectate ? 'Bot 1' : 'You';
  youLbl.htmlFor = you.id = 'solo-player';
  slotsBox.append(youLbl, you);
  const opps = [];
  for (let s = 1; s < m.starts; s++) {
    const lbl = document.createElement('label'); lbl.className = 'lbl';
    lbl.textContent = spectate && s === 1 ? 'Bot 2' : 'Slot ' + (s + 1);
    const sel = document.createElement('select'); sel.dataset.slot = String(s);
    lbl.htmlFor = sel.id = `solo-slot-${s}`;
    for (const [val, o] of Object.entries(OPPONENTS)) sel.add(new Option(o.label, val));
    sel.add(new Option('None', 'none'));
    sel.value = s === 1 && spectate ? 'zzzk' : 'none';
    // One bot for now: picking any bot here clears any other bot slot back to None.
    sel.onchange = () => {
      if (sel.value !== 'none') for (const o of opps) if (o !== sel && o.value !== 'none') o.value = 'none';
      updateHint();
    };
    slotsBox.append(lbl, sel);
    opps.push(sel);
  }
  slotsBox._you = you; slotsBox._opps = opps;
  const expand = $('extra-slots');
  expand.hidden = m.starts <= 2 || !$('mp').hidden || !$('campaign-setup').hidden;
  const setExpanded = value => {
    slotsBox.classList.toggle('expanded', value);
    expand.ariaExpanded = String(value);
    expand.textContent = value ? 'Fewer slots' : `More slots (${m.starts - 2})`;
  };
  setExpanded(false);
  expand.onclick = () => setExpanded(!slotsBox.classList.contains('expanded'));
  updateHint();
}
// addEventListener (not .onchange) so the multiplayer panel's own map handler coexists.
mapSelect.addEventListener('change', () => { renderMapInfo(); buildSlots(); });
$('spectate').addEventListener('change', buildSlots);   // toggling swaps "You" for a 2nd bot
function restoreSetup(setup) {
  mapSelect.value = MAPS.some(map => map.file === setup?.file) ? setup.file : MAP_LOCAL;
  $('spectate').checked = setup?.spectate === true;
  renderMapInfo();
  buildSlots();
  $('solo-position').value = setup?.position ?? '';
  $('practice-resources').checked = !!setup?.resources;
  $('practice-reveal').checked = !!setup?.reveal;
  if ([...slotsBox._you.options].some(option => option.value === setup?.player)) slotsBox._you.value = setup.player;
  const slot = slotsBox._opps[setup?.slot];
  if (slot && Object.hasOwn(OPPONENTS, setup.bot)) {
    slot.value = setup.bot;
    slot.onchange();
    if (setup.slot > 0) $('extra-slots').click();
  }
}
let savedSetup;
try { savedSetup = JSON.parse(localStorage.getItem(setupKey)); }
catch (error) { console.warn('Could not read sandbox setup', error); }
restoreSetup(savedSetup);
function currentSetup() {
  const slot = slotsBox._opps.findIndex(option => option.value !== 'none');
  return { file: mapSelect.value, slot, bot: slotsBox._opps[slot]?.value, player: slotsBox._you.value,
    spectate: $('spectate').checked, position: $('solo-position').value,
    resources: $('practice-resources').checked, reveal: $('practice-reveal').checked };
}
async function previewTerrain(file) {
  const assets = await loadAssets(file, null, undefined, (stage, fraction) => {
    $('library-status').textContent = `${stage}: ${Math.floor(fraction * 100)}%`;
  });
  let memory;
  const env = {
    js_file_size: index => assets[index].length,
    js_read_data: (index, dst, start, size) => new Uint8Array(memory.buffer, dst, size).set(assets[index].subarray(start, start + size)),
    js_sound_load: () => -1, js_sound_play() {}, js_sound_stop() {}, js_sound_is_playing: () => 0, js_sound_set_volume() {},
  };
  const { instance } = await instantiateWasm('openbw.wasm', { env, wasi_snapshot_preview1: makeWasi(() => memory) });
  const x = instance.exports;
  memory = x.memory;
  x._initialize();
  x.openbw_init(640, 480, 1, 0);
  x.openbw_reveal_map();
  x.openbw_set_external_minimap(1);
  x.openbw_render(0);
  const pixels = x.openbw_external_minimap();
  if (!pixels) throw new Error('This map has no preview.');
  const image = new ImageData(x.openbw_external_minimap_width(), x.openbw_external_minimap_height());
  image.data.set(new Uint8Array(memory.buffer, pixels, image.data.length));
  return image;
}
setupLibrary({maps: MAPS, read: currentSetup, restore: restoreSetup, preview: previewTerrain});
$('reset-setup').onclick = () => {
  restoreSetup(null);
  try { localStorage.removeItem(setupKey); }
  catch (error) { console.warn('Could not clear sandbox setup', error); }
};

const campaignProgressKey = 'openbw-campaign-progress-v2';
const campaignLegacyProgressKey = 'openbw-campaign-progress-v1';
const campaignCodeLimit = 70;
const campaignDebug = new URLSearchParams(location.search).get('campaign-debug') === '1';
const selectedMission = new URLSearchParams(location.search).get('mission');
const campaignMissionIds = ['terran01', 'terran02', 'terran03', 'terran04', 'terran05', 'terran06', 'terran07', 'terran08', 'terran09', 'terran10', 'zerg01', 'zerg02', 'zerg03', 'zerg04', 'zerg05', 'zerg06', 'zerg07', 'zerg08', 'zerg09', 'zerg10', 'protoss01', 'protoss02', 'protoss03', 'protoss04', 'protoss05', 'protoss06', 'protoss07', 'protoss08', 'protoss09', 'protoss10', 'bwprotoss01', 'bwprotoss02', 'bwprotoss03', 'bwprotoss04', 'bwprotoss05', 'bwprotoss06', 'bwprotoss07', 'bwprotoss08', 'bwterran01', 'bwterran02', 'bwterran03', 'bwterran04', 'bwterran05', 'bwterran06', 'bwterran07', 'bwterran08', 'bwzerg01', 'bwzerg02', 'bwzerg03', 'bwzerg04', 'bwzerg05', 'bwzerg06', 'bwzerg07', 'bwzerg08', 'bwzerg09', 'bwzerg10'];
const campaignOptionalMissionIds = ['tutorial', 'bwzergbonus'];
const campaignSupportedMissionIds = [...campaignMissionIds, ...campaignOptionalMissionIds];
let campaignManifest = null;
let campaignDownload = null;
function campaignEditionIds(edition = $('campaign-edition').value, includeOptional = true) {
  return campaignSupportedMissionIds.filter(id => id.startsWith('bw') === (edition === 'bw') && (!campaignOptionalMissionIds.includes(id) || includeOptional && campaignUnlocked(id)));
}
function campaignMenuAddress(mission = $('mission-select').value) {
  const address = new URL(location.origin + location.pathname);
  address.searchParams.set('campaign', '1');
  address.searchParams.set('edition', mission.startsWith('bw') ? 'bw' : 'sc');
  if (new URLSearchParams(location.search).get('viewport-debug') === '1') address.searchParams.set('viewport-debug', '1');
  if (campaignOptionalMissionIds.includes(mission)) address.searchParams.set('mission', mission);
  if (campaignDebug) address.searchParams.set('campaign-debug', '1');
  return address;
}
function campaignProgress() {
  let value = null, legacy = null;
  try {
    const saved = localStorage.getItem(campaignProgressKey);
    if (saved !== null) value = JSON.parse(saved);
    else legacy = JSON.parse(localStorage.getItem(campaignLegacyProgressKey) || 'null');
  } catch {}
  const importedPrefix = value?.version === 2 && value.victories && typeof value.victories === 'object' && !Array.isArray(value.victories) && Number.isInteger(value.importedPrefix) && value.importedPrefix >= 0 && value.importedPrefix <= campaignCodeLimit && campaignMissionIds.slice(0, value.importedPrefix).every(id => !Object.hasOwn(value.victories, id) || value.victories[id] === true) ? value.importedPrefix : 0;
  const imported = new Set(campaignMissionIds.slice(0, importedPrefix));
  const victories = Object.fromEntries(campaignSupportedMissionIds.map(id => [id, value?.version === 2 ? value.victories?.[id] === true || imported.has(id) : legacy?.version === 1 && Array.isArray(legacy.completed) && legacy.completed.includes(id)]));
  const nextScenarios = Object.fromEntries(campaignSupportedMissionIds.filter(id => victories[id] && campaignScenarioName(value?.nextScenarios?.[id])).map(id => [id, value.nextScenarios[id]]));
  const completed = campaignSupportedMissionIds.filter(id => victories[id]);
  const bonusUnlocked = victories.bwzerg09 === true && (value?.bonusUnlocked === true || /^Bonus\.scx$/i.test(nextScenarios.bwzerg09 || '') || victories.bwzergbonus === true);
  if (!campaignDebug && legacy?.version === 1 && Array.isArray(legacy.completed)) {
    try { saveCampaignProgress({ victories, importedPrefix: 0 }); } catch {}
  }
  return { version: 2, victories, completed, importedPrefix, nextScenarios, bonusUnlocked };
}
function saveCampaignProgress(progress) {
  localStorage.setItem(campaignProgressKey, JSON.stringify({ version: 2, victories: progress.victories, importedPrefix: progress.importedPrefix || 0, nextScenarios: progress.nextScenarios || {}, bonusUnlocked: progress.bonusUnlocked === true }));
}
function campaignScenarioName(value) {
  return typeof value === 'string' && /^(?:(?:terran|zerg|protoss)\d{2}[a-z]?|bonus)\.sc[mx]$/i.test(value) ? value : null;
}
function saveCampaignVictory(missionId, nextScenario = '') {
  if (campaignDebug) throw new Error('Campaign progress is read-only in debug mode.');
  if (!campaignSupportedMissionIds.includes(missionId)) throw new Error('Unsupported mission victory.');
  if (typeof nextScenario !== 'string' || nextScenario && !campaignScenarioName(nextScenario)) throw new Error('Unsupported next scenario.');
  const progress = campaignProgress();
  progress.victories[missionId] = true;
  if (missionId === 'bwzerg09' && /^Bonus\.scx$/i.test(nextScenario)) progress.bonusUnlocked = true;
  if (nextScenario) progress.nextScenarios[missionId] = nextScenario;
  else delete progress.nextScenarios[missionId];
  saveCampaignProgress(progress);
}
function campaignSequentialProgress(progress = campaignProgress()) {
  let cleared = 0;
  while (cleared < campaignMissionIds.length && progress.victories[campaignMissionIds[cleared]]) cleared++;
  return Math.max(cleared, progress.importedPrefix);
}
function campaignProgressCode(completed) {
  if (!Number.isInteger(completed) || completed < 0 || completed > campaignCodeLimit) throw new Error('Unsupported campaign progress.');
  return cyrb53(new TextEncoder().encode(`OpenBW campaign progress v1:${completed}`)).slice(-6);
}
function campaignDecodeCode(code) {
  if (typeof code !== 'string') return null;
  const normalized = code.trim().toLowerCase();
  if (!/^[a-f0-9]{6}$/.test(normalized)) return null;
  for (let completed = 0; completed <= campaignCodeLimit; completed++) if (campaignProgressCode(completed) === normalized) return completed;
  return null;
}
function campaignApplyCode(code) {
  if (campaignDebug) throw new Error('Progress codes are disabled in debug mode.');
  const parts = code.trim().toLowerCase().match(/^([a-f0-9]{6})-?([a-f0-9]{6})$/);
  if (parts) {
    const progress = campaignProgress();
    let changed = false;
    for (const [index, bw] of [false, true].entries()) {
      const ids = campaignMissionIds.filter(id => id.startsWith('bw') === bw);
      const cleared = campaignDecodeCode(parts[index + 1]);
      if (cleared === null || cleared > ids.length) throw new Error('Invalid two-edition progress code.');
      for (const id of ids.slice(0, cleared)) {
        if (!progress.victories[id]) changed = progress.victories[id] = true;
      }
    }
    if (changed) saveCampaignProgress(progress);
    return changed;
  }
  const completed = campaignDecodeCode(code);
  if (completed === null) throw new Error('Invalid six-character progress code.');
  const progress = campaignProgress();
  if (completed <= campaignSequentialProgress(progress)) return false;
  for (const id of campaignMissionIds.slice(0, completed)) progress.victories[id] = true;
  progress.importedPrefix = completed;
  saveCampaignProgress(progress);
  return true;
}
function campaignUnlocked(missionId) {
  if (campaignOptionalMissionIds.includes(missionId)) return missionId === 'tutorial' || campaignDebug || campaignProgress().bonusUnlocked;
  const index = campaignMissionIds.indexOf(missionId);
  const victories = campaignProgress().victories;
  const first = missionId.startsWith('bw') ? campaignMissionIds.findIndex(id => id.startsWith('bw')) : 0;
  return index >= 0 && (campaignDebug || campaignMissionIds.slice(first, index).every(id => victories[id] === true));
}
function campaignNextMission(missionId, nextScenario = '') {
  let next;
  if (missionId === 'tutorial') next = 'terran01';
  else if (missionId === 'bwzerg09' && /^Bonus\.scx$/i.test(nextScenario)) next = 'bwzergbonus';
  else if (missionId === 'bwzergbonus') next = 'bwzerg10';
  else {
    const editionIds = campaignMissionIds.filter(id => id.startsWith('bw') === missionId.startsWith('bw'));
    const index = editionIds.indexOf(missionId);
    if (index >= 0) next = editionIds[index + 1];
  }
  return campaignSupportedMissionIds.includes(next) ? next : null;
}
function campaignTutorialChoice(missionId, progress = campaignProgress()) {
  if (campaignDebug) return null;
  if (missionId === 'tutorial') return { mission: 'terran01', label: 'Skip to Wasteland', primary: 'Play Tutorial' };
  if (missionId === 'terran01' && !progress.victories.tutorial && !progress.victories.terran01) return { mission: 'tutorial', label: 'Play Tutorial', primary: 'Skip Tutorial' };
  return null;
}
function campaignSelectedAsset(missionId, savedVariant) {
  const parameters = new URLSearchParams(location.search);
  const pinned = parameters.get('mission') === missionId ? parameters.get('variant') : null;
  const previous = campaignVariants[missionId]?.previous;
  const variant = savedVariant ?? pinned ?? (previous ? campaignProgress().nextScenarios[previous] : '') ?? '';
  return resolveCampaignMission(missionId, variant);
}
function selectGameMode(campaign, multiplayer = false) {
  $('mp-host-confirm').hidden = true;
  if (multiplayer) $('mp-setup').hidden = false;
  $('controls').dataset.mode = campaign ? 'campaign' : multiplayer ? 'multiplayer' : 'sandbox';
  $('overlay').scrollTop = 0;
  if (!campaign) probeMeleeMaps();
  const selected = campaign ? 'mode-campaign' : multiplayer ? 'mode-multiplayer' : 'mode-sandbox';
  for (const tab of $('play-modes').children) {
    tab.setAttribute('aria-selected', String(tab.id === selected));
    tab.tabIndex = tab.id === selected ? 0 : -1;
  }
  $('campaign-setup').hidden = !campaign;
  $('overlay').classList.add('menu-mode');
  $('mp').hidden = !multiplayer;
  $('extra-slots').hidden = campaign || multiplayer || curMap().starts <= 2;
  $('map-row').hidden = $('map-info').hidden = campaign;
  $('load-wrap').hidden = multiplayer;
  for (const id of ['slots', 'spectate-row', 'lobby-hint', 'sandbox-start', 'terrain-panel', 'sandbox-library', 'practice-options']) $(id).hidden = campaign || multiplayer;
  if (campaign) loadSelectedMission();
}
function loadSelectedMission() {
  for (const choice of $('edition-switch').children)
    choice.ariaPressed = String(choice.dataset.edition === $('campaign-edition').value);
  for (const option of $('mission-select').options) option.disabled = !campaignUnlocked(option.value);
  const editionIds = campaignEditionIds();
  if (!editionIds.includes($('mission-select').value) || !campaignUnlocked($('mission-select').value)) $('mission-select').value = editionIds.find(id => id !== 'tutorial' && campaignUnlocked(id) && !campaignProgress().completed.includes(id)) || editionIds[0] || '';
  const missionId = $('mission-select').value;
  $('mission-type').textContent = $('mission-select').selectedOptions[0]?.parentElement.label || 'Campaign';
  $('campaign-launch').dataset.faction = missionId.replace(/^bw/, '').replace(/\d+$/, '');
  $('campaign-start').disabled = !editionIds.length;
  if (!editionIds.length) {
    campaignManifest = null;
    $('campaign-selected-name').textContent = 'Brood War';
    $('mission-size').textContent = 'Missions are not available yet.';
    $('campaign-resume').hidden = true;
    renderCampaignSelection();
    return;
  }
  if (!campaignSupportedMissionIds.includes(missionId)) return;
  $('campaign-selected-name').textContent = $('mission-select').selectedOptions[0].textContent;
  renderCampaignSelection();
  refreshCampaignSaves(missionId);
  campaignManifest = null;
  const complete = campaignProgress().completed.includes(missionId);
  $('mission-size').textContent = complete ? 'Completed' : '';
  let selection;
  try { selection = campaignSelectedAsset(missionId); }
  catch (error) { $('mission-size').textContent = error.message; $('campaign-start').disabled = true; return; }
  if (selection.label) $('campaign-selected-name').textContent += ` (${selection.label})`;
  campaignUI.describeMission(missionId, selection.assetId, $('campaign-selected-name').textContent);
  fetch(`data/campaign/${selection.assetId}.json`).then(response => {
    if (!response.ok) throw new Error('Mission download unavailable.');
    return response.json();
  }).then(manifest => {
    validateMissionManifest(manifest, missionId, selection.scenario);
    if ($('mission-select').value !== missionId || campaignSelectedAsset(missionId).assetId !== selection.assetId) return;
    campaignManifest = manifest;
    $('mission-size').textContent = `${['Zerg', 'Terran', 'Protoss'][manifest.race]} · ${(manifest.pack.bytes / 1048576).toFixed(2)} MB${complete ? ' · Completed' : ''}`;
  }).catch(error => { if ($('mission-select').value === missionId) $('mission-size').textContent = error.message; });
}
function renderCampaignSelection() {
  const progress = campaignProgress(), completed = progress.completed;
  const choice = campaignTutorialChoice($('mission-select').value, progress);
  $('campaign-tutorial-choice').hidden = !choice;
  $('campaign-tutorial-choice').disabled = !choice;
  $('campaign-tutorial-choice').querySelector('span').textContent = choice?.label || '';
  $('campaign-start').classList.toggle('secondary', choice?.mission === 'tutorial');
  $('campaign-tutorial-choice').classList.toggle('secondary', choice?.mission === 'terran01');
  $('campaign-start-label').textContent = choice?.primary || ($('mission-select').value === 'tutorial' ? 'Play Tutorial' : 'Start Mission');
  setIcon($('campaign-start'), choice?.mission === 'tutorial' ? 'skip-forward' : 'play');
  setIcon($('campaign-tutorial-choice'), choice?.mission === 'terran01' ? 'skip-forward' : 'play');
  $('campaign-tutorial-info').hidden = !choice;
  const list = $('campaign-missions');
  const membership = campaignEditionIds().join(',');
  if (!list.querySelector('input') || list.dataset.missions !== membership) {
    list.replaceChildren();
    list.dataset.missions = membership;
    let chapter = '', group;
    for (const option of $('mission-select').options) {
      if (!campaignEditionIds().includes(option.value)) continue;
      const label = option.parentElement.label || '';
      if (label && label !== chapter) {
        const heading = document.createElement('summary'); heading.className = 'campaign-episode'; heading.textContent = label;
        group = document.createElement('details');
        try { group.open = sessionStorage.getItem(`openbw-episode:${label}`) === 'open'; }
        catch (error) { console.warn('Episode preference unavailable', error); }
        group.ontoggle = event => {
          try { sessionStorage.setItem(`openbw-episode:${label}`, event.currentTarget.open ? 'open' : 'closed'); }
          catch (error) { console.warn('Could not remember episode', error); }
        };
        group.append(heading);
        list.append(group); chapter = label;
      }
      const row = document.createElement('label');
      row.className = 'mission-row';
      const radio = document.createElement('input');
      radio.type = 'radio'; radio.name = 'campaign-mission'; radio.value = option.value;
      radio.onchange = () => {
        $('mission-select').value = radio.value;
        loadSelectedMission();
        if (coarsePointer() && innerWidth < 600 && innerHeight >= innerWidth)
          $('campaign-launch').scrollIntoView({ block: 'nearest' });
      };
      const name = document.createElement('span');
      name.className = 'mission-name'; name.textContent = option.textContent;
      const state = document.createElement('span');
      state.className = 'mission-state';
      row.append(radio, name, state); group.append(row);
    }
  }
  for (const radio of list.querySelectorAll('input')) {
    radio.disabled = !campaignUnlocked(radio.value);
    radio.checked = radio.value === $('mission-select').value;
    if (radio.checked) radio.closest('details').open = true;
    const state = radio.parentElement.querySelector('.mission-state');
    state.textContent = radio.disabled ? completed.includes(radio.value) ? 'Won (locked)' : 'Locked' : completed.includes(radio.value) ? 'Completed' : 'Available';
    state.classList.toggle('completed', !radio.disabled && completed.includes(radio.value));
    if (radio.disabled || completed.includes(radio.value)) setIcon(state, radio.disabled ? 'lock' : 'check');
  }
  const editionIds = campaignEditionIds($('campaign-edition').value, false);
  for (const episode of list.querySelectorAll('details')) {
    const header = episode.querySelector('summary');
    header.dataset.title ||= header.textContent;
    const ids = [...episode.querySelectorAll('input')].map(input => input.value).filter(id => editionIds.includes(id));
    if (ids.length) header.textContent = `${header.dataset.title} · ${Math.round(100 * ids.filter(id => completed.includes(id)).length / ids.length)}%`;
  }
  const cleared = editionIds.filter(id => completed.includes(id)).length;
  $('campaign-progress').hidden = campaignDebug;
  $('campaign-tools').hidden = campaignDebug;
  $('campaign-codes').hidden = campaignDebug;
  $('campaign-code').value = [false, true].map(bw => {
    const ids = campaignMissionIds.filter(id => id.startsWith('bw') === bw);
    const firstIncomplete = ids.findIndex(id => !progress.victories[id]);
    return campaignProgressCode(firstIncomplete < 0 ? ids.length : firstIncomplete);
  }).join('-');
  $('campaign-progress').querySelector('span').textContent = `${cleared} of ${editionIds.length} completed`;
  $('campaign-progress').querySelector('progress').max = Math.max(1, editionIds.length);
  $('campaign-progress').querySelector('progress').value = cleared;
}
function campaignAddress(mission, resume = null, fresh = false, variant = '') {
  const address = new URL(location.origin + location.pathname);
  address.searchParams.set('mission', mission);
  address.searchParams.set('autostart', '1');
  if (new URLSearchParams(location.search).get('viewport-debug') === '1') address.searchParams.set('viewport-debug', '1');
  if (resume) address.searchParams.set('resume', resume);
  if (fresh) address.searchParams.set('fresh', '1');
  if (variant) address.searchParams.set('variant', resolveCampaignMission(mission, variant).scenario);
  if (campaignDebug) address.searchParams.set('campaign-debug', '1');
  return address;
}
async function exportCampaignSave(key, button, status) {
  button.disabled = true;
  try {
    const save = await (await campaignSaves()).readCampaignSave(key);
    if (!save) throw new Error('Saved game was not found.');
    const url = URL.createObjectURL(new Blob([JSON.stringify(save)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    const source = key.startsWith('auto:') ? 'autosave' : key.replace(':', '-');
    link.download = `openbw-${save.mission}-${source}.json`;
    try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    status.textContent = 'Save download started.';
  } catch (error) {
    status.textContent = `Save export failed: ${error.message}`;
  } finally { button.disabled = false; }
}

async function refreshCampaignSaves(mission) {
  $('campaign-latest').hidden = true;
  $('save-management').hidden = campaignDebug;
  $('campaign-resume').hidden = true;
  $('resume-time').textContent = '';
  if (campaignDebug) { $('campaign-resume').hidden = true; $('campaign-saves').replaceChildren(); return; }
  try {
    const storage = await campaignSaves();
    const summaries = await storage.listCampaignSaves();
    if ($('mission-select').value !== mission) return;
    campaignUI.presentSaves(mission, summaries);
    const autosave = summaries.find(save => save.key === `auto:${mission}`);
    const latest = summaries.find(save => save.key.startsWith('auto:') && campaignUnlocked(save.mission));
    if (latest && latest !== autosave) {
      $('campaign-latest').hidden = false;
      $('campaign-latest').textContent = `Continue ${latest.title} · ${new Date(latest.savedAt).toLocaleString()}`;
      $('campaign-latest').onclick = () => location.replace(campaignAddress(latest.mission, latest.key));
    }
    $('campaign-resume').hidden = !autosave;
    $('resume-time').textContent = autosave ? `Autosaved ${new Date(autosave.savedAt).toLocaleString()}` : '';
    $('campaign-resume').title = autosave ? `Resume ${autosave.title}` : '';
    $('campaign-resume').onclick = () => location.replace(campaignAddress(mission, autosave.key));
    const container = $('campaign-saves');
    container.replaceChildren();
    if (!summaries.length) return;
    const heading = document.createElement('h3'); heading.textContent = 'Saved Games'; container.append(heading);
    for (const save of summaries) {
      const row = document.createElement('div'); row.className = 'campaign-save-row';
      row.dataset.mission = save.mission;
      const label = document.createElement('div');
      if (save.thumbnail) {
        const preview = document.createElement('img');
        preview.alt = ''; preview.src = save.thumbnail; label.append(preview);
      }
      const title = document.createElement('strong'); title.textContent = save.name ? `${save.name} · ${save.title}` : save.title;
      const detail = document.createElement('small');
      const seconds = Math.floor(save.frame / 16);
      const [kind, id] = save.key.split(':');
      const saveKind = {auto: 'Autosave', older: 'Previous autosave', oldest: 'Older autosave', quick: 'Quick save', slot: `Slot ${id}`}[kind];
      detail.textContent = `${saveKind} · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ${new Date(save.savedAt).toLocaleString()}`;
      label.append(title, detail);
      const resume = document.createElement('button'); resume.type = 'button'; resume.title = resume.ariaLabel = `Resume ${save.title}`;
      resume.innerHTML = '<i data-lucide="play"></i>'; resume.disabled = !campaignUnlocked(save.mission);
      resume.onclick = () => location.replace(campaignAddress(save.mission, save.key));
      const backup = document.createElement('button'); backup.type = 'button';
      backup.title = backup.ariaLabel = `Export ${title.textContent} · ${saveKind}`;
      resume.title = resume.ariaLabel = `Resume ${title.textContent} · ${saveKind}`;
      backup.innerHTML = '<i data-lucide="download"></i>';
      backup.onclick = () => exportCampaignSave(save.key, backup, $('mission-size'));
      const remove = document.createElement('button'); remove.type = 'button';
      remove.innerHTML = '<i data-lucide="trash-2"></i>';
      remove.title = remove.ariaLabel = `Delete ${title.textContent} · ${saveKind}`;
      remove.onclick = async () => {
        if (!confirm(`Delete ${saveKind} for ${title.textContent} from ${new Date(save.savedAt).toLocaleString()}?`)) return;
        try { await storage.deleteCampaignSave(save.key); await refreshCampaignSaves($('mission-select').value); }
        catch (error) { $('mission-size').textContent = `Saved game could not be deleted: ${error.message}`; }
      };
      row.append(label, resume, backup, remove); container.append(row);
    }
    renderIcons(container);
    $('filter-saves').onchange();
  } catch (error) { $('mission-size').textContent = `Saved games unavailable: ${error.message}`; }
}
$('import-save').onchange = async event => {
  const file = event.target.files[0];
  if (!file || campaignDebug) return;
  event.target.value = '';
  const status = $('import-status'), key = $('import-slot').value;
  try {
    if (file.size > 48 * 1024 * 1024) throw new Error('File exceeds 48 MB.');
    const storage = await campaignSaves();
    const value = storage.validateCampaignSave(JSON.parse(await file.text()));
    const existing = (await storage.listCampaignSaves()).find(save => save.key === key);
    if (existing && !confirm(`Replace ${existing.title} in slot ${key.split(':')[1]}?`)) return;
    await storage.writeCampaignSave(key, storage.sealCampaignSave({...value, savedAt: Date.now()}), existing?.savedAt ?? null);
    status.textContent = `Imported ${value.title}. ${campaignUnlocked(value.mission) ? 'Resume to verify playback.' : 'Unlock this mission to resume.'}`;
    await refreshCampaignSaves($('mission-select').value);
  } catch (error) { status.textContent = `Import failed: ${error.message}`; }
};
$('save-management').ontoggle = async () => {
  if (!$('save-management').open) return;
  try {
    const db = await idbOpen();
    let size = 0;
    const request = db.transaction('assets').objectStore('assets').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        if (String(cursor.key).startsWith('campaign:')) size += cursor.value.byteLength;
        cursor.continue();
      } else $('storage-summary').textContent = `Downloaded missions: ${(size / 1048576).toFixed(1)} MB · ${$('campaign-saves').querySelectorAll('.campaign-save-row').length} saves`;
    };
    request.onerror = () => { $('storage-summary').textContent = request.error.message; };
    db.close();
  } catch (error) { $('storage-summary').textContent = error.message; }
};
function validateMissionManifest(manifest, missionId, variant = '') {
  if (manifest.variant !== undefined && typeof manifest.variant !== 'string') throw new Error('Invalid mission variant metadata.');
  if (!campaignSupportedMissionIds.includes(missionId) || manifest.schemaVersion !== 1 || manifest.id !== missionId || !Number.isInteger(manifest.humanSlot) || manifest.humanSlot < 0 || manifest.humanSlot >= 8 || ![0, 1, 2].includes(manifest.race) || !Number.isInteger(manifest.contentVersion) || !Array.isArray(manifest.requirements) || !Array.isArray(manifest.files) || manifest.createStartingUnits !== undefined && typeof manifest.createStartingUnits !== 'boolean') throw new Error('Unsupported mission manifest.');
  if (!Number.isInteger(manifest.pack?.bytes) || manifest.pack.bytes <= 32 || manifest.pack.bytes > 32 * 1048576 || !/^[a-f0-9]{64}$/.test(manifest.pack.sha256)) throw new Error('Invalid mission pack metadata.');
  const selection = resolveCampaignMission(missionId, variant);
  if ((manifest.variant || '') !== selection.scenario) throw new Error('Mission manifest variant mismatch.');
  const url = new URL(manifest.pack.url, location.href);
  if (url.origin !== location.origin || url.pathname !== new URL(`data/campaign/${selection.assetId}.mpq`, location.href).pathname) throw new Error('Invalid mission pack location.');
  if (manifest.requirements.some(required => !/^(condition|action|briefing)\.\d+$/.test(required))) throw new Error('Invalid mission capability metadata.');
}
function campaignFailure(error, recoveryKey = null) {
  console.error('[campaign]', error);
  $('overlay').style.display = 'grid';
  $('controls').style.display = 'none';
  $('mission-briefing').close();
  $('mission-briefing').hidden = true;
  $('load-fresh').hidden = !campaignSupportedMissionIds.includes($('mission-select').value);
  const backup = $('load-export-save');
  backup.hidden = !recoveryKey;
  backup.onclick = recoveryKey ? () => exportCampaignSave(recoveryKey, backup, $('msg')) : null;
  loading.fail(error, error.name === 'AbortError' ? 'Mission loading cancelled.' : recoveryKey
    ? `Could not restore saved game: ${error.message} Your save was kept.`
    : `Mission unavailable: ${error.message}`);
}
const returnToStartup = () => location.replace(campaignMenuAddress());
$('load-return').onclick = returnToStartup;
$('load-fresh').onclick = () => location.replace(campaignAddress($('mission-select').value, null, true));
$('load-retry').onclick = () => location.reload();
$('load-cancel').onclick = () => campaignDownload?.abort();
$('mode-sandbox').onclick = () => selectGameMode(false);
$('mode-campaign').onclick = () => selectGameMode(true);
$('mode-multiplayer').onclick = () => { if (!$('mode-sandbox').disabled) selectGameMode(false, true); };
function navigateTabs(event) {
  const tabs = [...event.currentTarget.querySelectorAll('button:enabled')];
  const index = tabs.indexOf(event.target);
  const next = { ArrowLeft: index + tabs.length - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const tab = tabs[next % tabs.length];
  tab.click();
  tab.focus();
}
$('play-modes').addEventListener('keydown', navigateTabs);
$('go-tabs').addEventListener('keydown', navigateTabs);
$('mission-select').onchange = loadSelectedMission;
$('campaign-edition').onchange = loadSelectedMission;
for (const choice of $('edition-switch').children) choice.onclick = () => {
  if ($('campaign-edition').value === choice.dataset.edition) return;
  $('campaign-edition').value = choice.dataset.edition;
  loadSelectedMission();
  $('campaign-missions').scrollTop = 0;
};
$('campaign-tutorial-choice').onclick = () => {
  const choice = campaignTutorialChoice($('mission-select').value);
  if (!choice) { $('mission-size').textContent = 'The tutorial choice is no longer available.'; return; }
  $('mission-select').value = choice.mission;
  loadSelectedMission();
  $('campaign-start').click();
};
$('campaign-start').onclick = async () => {
  $('controls').style.display = 'none';
  loading.stage(0, 'Checking mission files…');
  $('campaign-start').disabled = true;
  $('campaign-tutorial-choice').disabled = true;
  $('mission-select').disabled = true;
  $('campaign-missions').disabled = true;
  $('campaign-resume').disabled = true;
  campaignDownload = new AbortController();
  $('load-actions').hidden = false;
  $('load-cancel').hidden = false;
  $('load-retry').hidden = true;
  $('load-return').hidden = true;
  $('load-export-save').hidden = true;
  let recoveryKey = null;
  try {
    const missionId = $('mission-select').value;
    if (!campaignSupportedMissionIds.includes(missionId)) throw new Error('Unsupported mission selection.');
    if (!campaignUnlocked(missionId)) throw new Error('Complete the preceding missions first.');
    if (chromePage === 'menu') {
      // A launch must not take the reload path that resumes an existing autosave.
      const selection = campaignSelectedAsset(missionId);
      location.replace(campaignAddress(missionId, null, true, selection.scenario));
      return;
    }
    const parameters = new URLSearchParams(location.search);
    let autoRevision = null;
    if (!campaignDebug) {
      try {
        const summaries = await (await campaignSaves()).listCampaignSaves();
        autoRevision = summaries.find(save => save.key === `auto:${missionId}`)?.savedAt ?? null;
      } catch (error) {
        console.warn('Cannot check previous autosaves', error);
        if (!confirm(`Saved games unavailable: ${error.message}\nStart without guaranteed autosaving?`)) return returnToStartup();
      }
    }
    const resumeKey = campaignDebug ? null : parameters.get('resume') || (parameters.get('autostart') === '1' && parameters.get('fresh') !== '1' ? `auto:${missionId}` : null);
    let resume = null;
    if (resumeKey) {
      try { resume = await (await campaignSaves()).readCampaignSave(resumeKey); }
      catch (error) { if (parameters.has('resume')) throw error; $('mission-size').textContent = `Recovery unavailable: ${error.message}`; throw error; }
      if (!resume && parameters.has('resume')) throw new Error('Saved game was not found.');
      if (resume && resume.mission !== missionId) throw new Error('Saved game belongs to a different mission.');
      if (resume) recoveryKey = resumeKey;
    }
    const selection = campaignSelectedAsset(missionId, resume?.variant);
    if (campaignManifest?.id !== missionId || (campaignManifest?.variant || '') !== selection.scenario) campaignManifest = null;
    if (!campaignManifest) {
      const response = await fetch(`data/campaign/${selection.assetId}.json`, { signal: campaignDownload.signal });
      if (!response.ok) throw new Error(`Mission manifest HTTP ${response.status}`);
      campaignManifest = await response.json();
      validateMissionManifest(campaignManifest, missionId, selection.scenario);
    }
    const address = new URL(location.href);
    address.searchParams.set('mission', campaignManifest.id);
    if (campaignManifest.variant) address.searchParams.set('variant', campaignManifest.variant);
    else address.searchParams.delete('variant');
    address.searchParams.set('autostart', '1');
    history.replaceState(null, '', address);
    $('controls').style.display = 'none';
    $('load-dossier').hidden = false;
    await boot({ mission: campaignManifest, resume, autoRevision, restarting: !!autoRevision && !resume,
      signal: campaignDownload.signal, slots: [{ slot: campaignManifest.humanSlot, race: campaignManifest.race }], mySlot: campaignManifest.humanSlot });
  } catch (error) { campaignFailure(error, recoveryKey); }
};
$('campaign-delete').onclick = async () => {
  try {
    const db = await idbOpen();
    const transaction = db.transaction('assets', 'readwrite');
    const store = transaction.objectStore('assets');
    store.openKeyCursor().onsuccess = event => {
      const cursor = event.target.result;
      if (!cursor) return;
      if (String(cursor.key).startsWith('campaign:')) store.delete(cursor.key);
      cursor.continue();
    };
    await new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error); transaction.onabort = () => reject(transaction.error); });
    db.close();
    $('mission-size').textContent = 'Mission downloads deleted.';
  } catch { $('mission-size').textContent = 'Mission downloads could not be deleted.'; }
};
$('campaign-code-copy').onclick = async () => {
  if (campaignDebug) return;
  const status = $('campaign-code-status');
  try { await navigator.clipboard.writeText($('campaign-code').value); status.textContent = 'Progress code copied.'; status.className = ''; }
  catch { $('campaign-code').focus(); $('campaign-code').select(); status.textContent = 'Clipboard unavailable.'; status.className = 'err'; }
};
$('campaign-code-apply').onclick = () => {
  const status = $('campaign-code-status');
  try {
    if (campaignApplyCode($('campaign-code-input').value)) {
      const progress = campaignProgress();
      const editionIds = campaignEditionIds().filter(id => id !== 'tutorial');
      $('mission-select').value = editionIds.find(id => !progress.victories[id] && campaignUnlocked(id)) || editionIds[editionIds.length - 1] || '';
      loadSelectedMission();
      status.textContent = 'Campaign progress restored.';
    } else { renderCampaignSelection(); status.textContent = 'Code is not ahead of current progress.'; }
    status.className = '';
  } catch (error) { status.textContent = error.message; status.className = 'err'; }
};
$('campaign-code-input').oninput = () => { $('campaign-code-apply').disabled = !$('campaign-code-input').value.trim(); };
$('campaign-code-input').addEventListener('keydown', event => { if (event.key === 'Enter' && !$('campaign-code-apply').disabled) $('campaign-code-apply').click(); });
$('campaign-reset').onclick = () => {
  const button = $('campaign-reset');
  if (button.dataset.confirm !== '1') {
    button.dataset.confirm = '1';
    button.title = button.ariaLabel = 'Confirm campaign progress reset';
    $('mission-size').textContent = 'Confirm progress reset.';
    return;
  }
  try { localStorage.removeItem(campaignProgressKey); localStorage.removeItem(campaignLegacyProgressKey); $('mission-size').textContent = 'Campaign progress reset.'; }
  catch { $('mission-size').textContent = 'Campaign progress could not be reset.'; }
  delete button.dataset.confirm;
  button.title = button.ariaLabel = 'Reset campaign progress';
  $('campaign-code-input').value = ''; $('campaign-code-apply').disabled = true; $('campaign-code-status').textContent = '';
  $('mission-select').value = campaignEditionIds()[0] || '';
  loadSelectedMission();
};
if (campaignSupportedMissionIds.includes(selectedMission)) {
  $('campaign-edition').value = selectedMission.startsWith('bw') ? 'bw' : 'sc';
  $('mission-select').value = selectedMission;
  selectGameMode(true);
  if (new URLSearchParams(location.search).get('autostart') === '1') $('campaign-start').click();
} else if (!location.search || new URLSearchParams(location.search).get('campaign') === '1') {
  if (new URLSearchParams(location.search).get('edition') === 'bw') $('campaign-edition').value = 'bw';
  const editionIds = campaignEditionIds();
  $('mission-select').value = editionIds.find(id => id !== 'tutorial' && campaignUnlocked(id) && !campaignProgress().completed.includes(id)) || editionIds[0] || '';
  selectGameMode(true);
} else {
  selectGameMode(false);
}
renderIcons(document);

function sandboxFailure(error) {
  console.error('Game startup failed', error);
  $('overlay').style.display = 'grid';
  $('load-return').onclick = () => location.replace(sandboxAddress());
  $('load-return').textContent = 'Back to setup';
  $('load-retry').textContent = 'Reload';
  loading.fail(error, `Check the selected map and game files. ${error.message}`);
}

$('start-game').onclick = () => {
  const file = mapSelect.value;
  const setup = currentSetup();
  if (chromePage === 'menu') {
    // Keep a pending launch tab-local. Only successful games update the saved setup.
    try { sessionStorage.setItem(setupKey, JSON.stringify(setup)); }
    catch (error) {
      $('lobby-hint').textContent = `Could not transfer this setup to the game page: ${error.message}`;
      return;
    }
    $('controls').style.display = 'none';
    loading.stage(0, 'Opening game…');
    location.replace(sandboxAddress('launch'));
    return;
  }
  $('controls').style.display = 'none';
  const start = async session => {
    if (session.bot) {
      for (const module of new Set([session.bot.module, session.bot2?.module].filter(Boolean))) {
        const response = await fetch(`./${module}`, { method: 'HEAD' });
        if (response.status === 404 || response.status === 410) {
          if (chromePage === 'game') throw new Error(`${module} is not installed. Choose another opponent or select None.`);
          $('controls').style.display = 'block';
          $('lobby-hint').textContent = `${module} is not installed. Choose another opponent or select None.`;
          $('lobby-hint').scrollIntoView({block:'nearest'});
          return;
        }
      }
    }
    await boot(session);
    try { localStorage.setItem(setupKey, JSON.stringify(setup)); }
    catch (error) { console.warn('Could not remember sandbox setup', error); }
  };
  const starts = (MAPS.find((m) => m.file === file) || {}).starts || 2;
  // Bot vs Bot: two bots on two random start locations, watched as a spectator.
  if ($('spectate').checked) {
    const b1 = OPPONENTS[slotsBox._you.value];
    const s2 = setup.bot || 'zzzk';
    const b2 = OPPONENTS[s2];
    const picks = pickStartSlots(2, starts);
    const slots = [{ slot: picks[0], race: b1.race }, { slot: picks[1], race: b2.race }];
    // A normal game (full UI) rendered as a spectator: bot 1 drives slot 0 here, bot 2 runs
    // on a shadow replica boot() spins up. See the spectate handling in boot().
    const session = { slots, mySlot: picks[0], mapFile: file, spectate: true,
                      bot:  { slot: picks[0], module: b1.module },
                      bot2: { slot: picks[1], module: b2.module } };
    start(session).catch(sandboxFailure);
    return;
  }
  // Randomise which start location each player gets (slot = start location = colour).
  const botSel = slotsBox._opps.find((s) => s.value !== 'none');
  const picks = pickStartSlots(botSel ? 2 : 1, starts);
  if (setup.position !== '' && Number(setup.position) < starts) {
    const chosen = Number(setup.position);
    if (picks[1] === chosen) picks[1] = picks[0];
    picks[0] = chosen;
  }
  // resolveRace turns the Random sentinel (-1) into a concrete race.
  const slots = [{ slot: picks[0], race: resolveRace(+slotsBox._you.value) }];
  const session = { slots, mySlot: picks[0], mapFile: file, practice: setup };
  if (botSel) {
    const o = OPPONENTS[botSel.value];
    slots.push({ slot: picks[1], race: o.race });
    session.bot = { slot: picks[1], module: o.module };
  }
  // No bot -> a single occupied slot -> the sim runs non-competitive (no auto win/lose).
  start(session).catch(sandboxFailure);
};

if ($('mode-sandbox').ariaSelected === 'true') {
  const params = new URLSearchParams(location.search);
  const launch = chromePage === 'game' && params.get('launch') === '1';
  if (launch || params.get('restart') === '1') {
    history.replaceState(null, '', sandboxAddress());
    $('controls').style.display = 'none';
    try {
      if (launch) {
        const pending = JSON.parse(sessionStorage.getItem(setupKey));
        if (!MAPS.some(map => map.file === pending?.file)) throw new Error('The selected sandbox setup is no longer available.');
        sessionStorage.removeItem(setupKey);
        restoreSetup(pending);
      }
      queueMicrotask(() => $('start-game').click());
    } catch (error) { sandboxFailure(error); }
  }
}

// Load any .scx/.scm from disk (read locally, never uploaded): You on slot 0, a computer
// opponent on slot 1 if one is selected above.
$('load-map').onclick = () => $('map-file').click();
$('map-file').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  try {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const id = 'custom:' + f.name;
    mapCache.set(id, bytes);   // fetchMap returns this straight from cache — no network
    const slots = [{ slot: 0, race: resolveRace(+slotsBox._you.value) }];
    const session = { slots, mySlot: 0, mapFile: id, practice: currentSetup() };
    const botSel = slotsBox._opps.find((s) => s.value !== 'none');
    if (botSel) { const o = OPPONENTS[botSel.value]; slots.push({ slot: 1, race: o.race }); session.bot = { slot: 1, module: o.module }; }
    $('controls').style.display = 'none';
    boot(session).catch(sandboxFailure);
  } catch (err) { $('lobby-hint').textContent = 'Error reading map: ' + err.message; console.error(err); }
});

// --- multiplayer: short-code setup and direct WebRTC gameplay -------------------
// The server exchanges setup data only. Both players choose races and mark ready
// before the host can start the existing direct-P2P lockstep game.
//
// After the channel opens both sit in a lobby until the host starts a 5s countdown; races
// lock for the final 2s. The host is authoritative for the final slot list, and the map is
// hash-verified so peers can't silently run different terrain.
const MP_DELAY = 4;        // input delay in frames (~170 ms at "fastest")
const COUNTDOWN = 5, LOCK_AT = 2;

for (let index = 2; index < 8; index++) {
  const row = $('mp-s0').cloneNode(true);
  for (const element of [row, ...row.querySelectorAll('[id]')]) element.id = element.id.replace(/0$/, String(index));
  row.hidden = true;
  $('mp-rows').appendChild(row);
}
const mp = {
  setup: $('mp-setup'),
  host: $('mp-host'), join: $('mp-join'),
  stepInvite: $('mp-step-invite'), inviteHint: $('mp-invite-hint'),
  inInvite: $('mp-in-invite'), accept: $('mp-accept'),
  stepShare: $('mp-step-share'), shareHint: $('mp-share-hint'), out: $('mp-out'), copy: $('mp-copy'),
  cancel: $('mp-cancel'), expires: $('mp-expires'),
  lobby: $('mp-lobby'), start: $('mp-start'), status: $('mp-status'),
  ready: $('mp-ready'), readyStates: Array.from({ length: 8 }, (_, index) => $('mp-ready-' + index)),
  loadLabels: Array.from({ length: 8 }, (_, index) => $('mp-load-' + index)), loadBars: Array.from({ length: 8 }, (_, index) => $('mp-load-progress-' + index)), loadRetry: $('mp-load-retry'),
  s: Array.from({ length: 8 }, (_, index) => $('mp-s' + index)), n: Array.from({ length: 8 }, (_, index) => $('mp-n' + index)), r: Array.from({ length: 8 }, (_, index) => $('mp-r' + index)),
  giMap: $('mp-gi-map'), giSpeed: $('mp-gi-speed'), giPlayers: $('mp-gi-players'),
};

// Random is a lobby choice, not something the engine understands. The host resolves it
// the instant the countdown ends and puts the concrete races in the authoritative `start`
// message, so both peers init from an identical list and neither rolls its own dice.
const RACES = [{ v: 1, n: 'Terran' }, { v: 0, n: 'Zerg' }, { v: 2, n: 'Protoss' }, { v: -1, n: 'Random' }];
const fillRaces = (sel) => { for (const r of RACES) sel.add(new Option(r.n, r.v)); };
const resolveRace = (r) => (r === -1 ? [0, 1, 2][(Math.random() * 3) | 0] : r);
const mpSay = (t, cls = '') => { mp.status.textContent = t; mp.status.className = cls; };
const mpShow = (el, on) => { el.style.display = on ? 'block' : 'none'; };

for (const sel of mp.r) fillRaces(sel);
function probeMeleeMaps() {
  if (mapProbesStarted) return;
  mapProbesStarted = true;
  MAPS.slice(1).forEach(async m => {
    const option = [...mapSelect.options].find(o => o.value === m.file);
    try {
      const response = await fetch(m.file, { method: 'HEAD' });
      if (response.status === 404 || response.status === 410) {
        option.text = `${m.name} (unavailable)`;
        option.disabled = true;
        if (mapSelect.value === m.file) {
          mapSelect.value = MAP_LOCAL;
          renderMapInfo();
          buildSlots();
          $('map-info').textContent += ` · ${m.name} unavailable`;
        }
      }
    } catch (error) {
      // Some sources allow downloads but reject HEAD. Leave the real download available.
      option.text = `${m.name} (unverified)`;
    }
  });
}
if ($('mode-sandbox').getAttribute('aria-selected') === 'true') probeMeleeMaps();

// Race is picked in the lobby, not before hosting — the handshake only carries the
// starting value, and either side can change it until the countdown locks.
const START_RACE = 1;   // Terran
let mpLink = null, mpRole = null, mpMap = MAPS[0].file, mpLocked = false;
let mpRoom = null, mpConnected = false, mpExpiryTimer = 0, mpConnectionTimer = 0;
let mpCountdownTimer = 0, mpCountingDown = false;
let mpSetupGeneration = 0;
let mpPlayer = 0, mpCapacity = 2, mpRosterVersion = 0, mpLobbyVersion = 0, mpServerVersion = -1;
const lobbyChat = setupLobbyChat(() => mpLink, () => mpPlayer);
let mpStarted = false, mpAdmissionLocked = false, mpSealing = false, mpCode = '';
const mpMembers = Array(8).fill(null), mpOffers = new Map(), mpPeerTimers = new Map();
const mpReadyFlags = Array(8).fill(false), mpRaceRevisions = Array(8).fill(0);
const mpLoadStates = Array.from({ length: 8 }, () => ({ phase: 'Waiting', percent: 0, stagePercent: 0, ready: false }));
let mpPrepared = null, mpLoadController = null, mpExpectedMapHash = '';

// Choosing a role is one-way until it fails or the game starts. Without this, clicking
// Host and Join in any order left both flows' panels on screen at once.
function mpHideSteps() {
  for (const el of [mp.stepInvite, mp.stepShare, mp.lobby, mp.cancel]) mpShow(el, false);
}
function mpResetSteps() {
  for (const el of [mp.stepInvite, mp.stepShare]) {
    el.classList.remove('done');
    for (const c of el.querySelectorAll('input, button')) c.disabled = false;
  }
}
function mpSetRole(role) {
  if (mpRole) return false;                 // already committed
  selectGameMode(false, true);
  $('mode-sandbox').disabled = $('mode-campaign').disabled = true;
  for (const id of ['sandbox-start', 'map-row', 'map-info', 'slots', 'spectate-row', 'lobby-hint']) $(id).hidden = true;
  mpShow(mp.setup, false);
  const address = new URL(location.href);
  address.searchParams.set('campaign', '0');
  history.replaceState(null, '', address);
  mpRole = role;
  mpSetupGeneration++;
  mp.host.disabled = mp.join.disabled = true;
  mpHideSteps();
  return true;
}
function mpResetRole() {                    // let the user try again after a failure
  lobbyChat.clear();
  mpSetupGeneration++;
  mpLoadController?.abort(); mpLoadController = null; mpPrepared = null;
  for (let index = 0; index < 8; index++) mpLoadStates[index] = { phase: 'Waiting', percent: 0, stagePercent: 0, ready: false };
  for (const timer of mpPeerTimers.values()) clearTimeout(timer);
  mpPeerTimers.clear(); mpOffers.clear(); mpMembers.fill(null);
  mpStarted = false; mpAdmissionLocked = false; mpSealing = false;
  mpPlayer = 0; mpCapacity = 2; mpRosterVersion = 0; mpLobbyVersion = 0; mpServerVersion = -1; mpCode = '';
  clearInterval(mpExpiryTimer); clearTimeout(mpConnectionTimer);
  clearTimeout(mpCountdownTimer); mpCountingDown = false;
  mpRoom?.close(); mpRoom = null;
  mpConnected = false; mpLocked = false;
  mpReadyFlags.fill(false); mpRaceRevisions.fill(0); mp.ready.checked = false;
  for (const select of mp.r) select.value = String(START_RACE);
  $('mode-sandbox').disabled = $('mode-campaign').disabled = false;
  mp.inInvite.readOnly = false;
  mp.accept.style.display = '';
  mp.inviteHint.textContent = 'Game Code';
  mpRole = null;
  if (mpLink) { try { mpLink.close(); } catch {} mpLink = null; }
  mp.host.disabled = mp.join.disabled = false;
  mapSelect.disabled = false;
  mp.start.disabled = true;
  mpResetSteps();
  mpHideSteps();
  selectGameMode(false, true);
  mpShow(mp.setup, true);
}

const mpNet = () => import('./net.js?v=' + BUILD);

const mpBoot = (slots, mySlot, playerSlots) => {
  lobbyChat.clear();
  if (!mpCanStart()) { mpCancelCountdown(true); return; }
  mpStarted = true;
  const pendingNetwork = { controls: [], closed: [] };
  mpLink.onControl = (message, player) => { if (pendingNetwork.controls.length < 2000) pendingNetwork.controls.push([message, player]); };
  mpLink.onClose = (player, why) => pendingNetwork.closed.push([player, why]);
  for (const timer of mpPeerTimers.values()) clearTimeout(timer);
  mpPeerTimers.clear(); clearInterval(mpExpiryTimer);
  if (mpRole === 'host') mpRoom?.close();
  else mpRoom?.detach();
  mpRoom = null;
  for (const player of [...mpLink.links.keys()]) if (!mpMembers[player]) mpLink.remove(player);
  $('controls').style.display = 'none';
  boot({ slots, mySlot, playerSlots, pendingNetwork, link: mpLink, delay: MP_DELAY, isHost: mpRole === 'host', mapFile: mpMap, prepared: mpPrepared })
    .catch(sandboxFailure);
};

const mpRaceName = (r) => (RACES.find((x) => x.v === r) || RACES[0]).n;
const mpMine = () => mpPlayer;
function mpPlayers() { return mpMembers.flatMap((member, player) => member ? [player] : []); }
function mpMeshReady() {
  const players = mpPlayers();
  return !!mpLink && mpLink.ready(players) && players.every(player => mpMembers[player].connected && players.every(peer => peer === player || mpMembers[player].peers.includes(peer)));
}
function mpCanStart() { return mpConnected && mpPlayers().length >= 2 && mpMeshReady() && mpAllLoaded() && mpPlayers().every(player => mpReadyFlags[player]); }

function mpEnterLobby() {
  mpHideSteps();
  mpShow(mp.lobby, true);
  lobbyChat.start();
  mpShow(mp.stepShare, true);
  mpShow(mp.cancel, true);
  mp.out.value = mpCode;
  mp.giMap.textContent = (MAPS.find((m) => m.file === mpMap) || {}).name || '—';
  mp.start.style.display = mpRole === 'host' ? '' : 'none';
  mpUpdateLobby();
  mpSay(mpRole === 'host' ? 'Waiting for players...' : 'Connected.', 'ok');
  mpPreloadDependencies();
}
function mpAllLoaded() {
  return !!mpPrepared && mpPlayers().every(player => {
    const state = mpLoadStates[player];
    return state.ready && state.mapHash === mpPrepared.mapHash && state.engineHash === mpPrepared.engineHash && JSON.stringify(state.assetHashes) === JSON.stringify(mpPrepared.assetHashes);
  });
}
function mpUpdateLobby() {
  mp.giSpeed.textContent = 'Fastest';
  mp.giPlayers.textContent = `${mpPlayers().length} / ${mpCapacity}`;
  for (let index = 0; index < 8; index++) {
    const member = mpMembers[index];
    mp.s[index].hidden = index >= mpCapacity;
    mp.s[index].classList.toggle('open', !member);
    mp.s[index].classList.toggle('you', index === mpPlayer);
    mp.s[index].dataset.state = !member ? 'empty' : !member.connected ? 'connecting' : mpReadyFlags[index] ? 'ready' : 'waiting';
    mp.n[index].textContent = member ? (index === 0 ? 'Host' : `Player ${index + 1}`) + (index === mpPlayer ? ' (you)' : '') : 'Open';
    mp.r[index].disabled = !member || index !== mpPlayer || !mpConnected || mpLocked || mpReadyFlags[index];
    mp.r[index].ariaLabel = index === mpPlayer ? 'Your race' : `Player ${index + 1} race`;
    mp.readyStates[index].textContent = !member ? '' : !member.connected ? 'Connecting' : mpReadyFlags[index] ? 'Ready' : 'Not ready';
    mp.readyStates[index].classList.toggle('is-ready', mpReadyFlags[index]);
    const load = mpLoadStates[index];
    mp.loadLabels[index].textContent = !member ? 'Open slot' : load.ready ? 'Loaded' : load.phase === 'Failed' ? 'Download failed' : `${load.phase}: ${load.stagePercent}%`;
    mp.loadBars[index].value = member ? load.percent : 0;
    mp.loadBars[index].ariaLabel = `Player ${index + 1} download progress`;
  }
  mp.ready.checked = mpReadyFlags[mpMine()];
  mp.ready.disabled = !mpConnected || mpLocked || !mpLoadStates[mpMine()].ready || !mpMeshReady();
  mp.start.disabled = !mpCanStart() || mpCountingDown || mpSealing;
  mp.cancel.disabled = mpLocked;
  mp.loadRetry.hidden = mpLoadStates[mpMine()].phase !== 'Failed';
  if (mpCode && (mpServerVersion > 0 || mpRole === 'join')) mp.expires.textContent = mpAdmissionLocked ? 'Game starting' : `${mpCapacity - mpPlayers().length} open player slots`;
}

function mpPublishLobby() {
  mpUpdateLobby();
  if (mpRole !== 'host' || mpStarted) return;
  const members = mpMembers.slice(0, mpCapacity).map((member, player) => member && ({ ...member, race: +mp.r[player].value, revision: mpRaceRevisions[player], ready: mpReadyFlags[player], load: mpLoadStates[player] }));
  mpLink.sendControl({ t: 'lobby', version: ++mpLobbyVersion, roster: mpRosterVersion, members });
}
function mpSubmit(message) {
  if (mpRole === 'host') mpOnControl(message, 0);
  else mpLink?.sendControl(message, 0);
}

async function mpPreloadDependencies() {
  if (!mpConnected) return;
  mpLoadController?.abort();
  const controller = mpLoadController = new AbortController();
  const generation = mpSetupGeneration;
  mpPrepared = null;
  mpReadyFlags[mpMine()] = false;
  mpSubmit({ t: 'ready', ready: false, roster: mpRosterVersion, revisions: mpRaceRevisions.slice(0, mpCapacity) });
  let last = '';
  const report = (phase, fraction, ready = false, hashes = {}) => {
    if (generation !== mpSetupGeneration || controller !== mpLoadController) return;
    if (controller.signal.aborted && phase !== 'Failed') return;
    const stagePercent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
    const percent = ready ? 100 : phase === 'Game files' ? Math.floor(stagePercent * .8) : phase === 'Map' ? 80 + Math.floor(stagePercent * .1) : phase === 'Engine' ? 90 + Math.floor(stagePercent * .09) : phase === 'Verifying' ? 99 : 0;
    const signature = `${phase}:${stagePercent}:${ready}`;
    if (signature === last) return;
    last = signature;
    const state = { phase, percent, stagePercent, ready, ...hashes };
    mpLoadStates[mpMine()] = state;
    mpSubmit({ t: 'loading', ...state });
    mpUpdateLobby();
  };
  try {
    const assets = await loadAssets(mpMap, null, controller.signal, report);
    const mapHash = cyrb53(assets[3]);
    if (mapHash !== mpExpectedMapHash) throw new Error('Map differs from the host. Both players need the same map data.');
    report('Engine', 0);
    const url = './openbw.wasm' + (DEV ? '?t=' + Date.now() : '?v=' + BUILD);
    const bytes = new Uint8Array(await fetchWithProgress(url, 0, fraction => report('Engine', fraction), controller.signal));
    report('Verifying', 1);
    const module = await WebAssembly.compile(bytes);
    const engineHash = await missionDigest(bytes);
    const assetHashes = assets.slice(0, 3).map(cyrb53);
    if (generation !== mpSetupGeneration || controller !== mpLoadController) return;
    mpPrepared = { assets, module, map: mpMap, mapHash, engineHash, assetHashes };
    report('Loaded', 1, true, { mapHash, engineHash, assetHashes });
    if (mpPlayers().every(player => mpLoadStates[player].ready) && !mpAllLoaded()) mpSay('Game files or engine differ between players.', 'err');
  } catch (error) {
    if (controller.signal.aborted || generation !== mpSetupGeneration) return;
    controller.abort();
    report('Failed', 0);
    mpCancelCountdown(true);
    mpSay(error.message, 'err');
  }
}
mp.loadRetry.onclick = mpPreloadDependencies;

// Races may change freely in the lobby; both sides mirror each other until the lock.
const mpSendRace = () => {
  if (!mpLocked) mpSubmit({ t: 'race', race: +mp.r[mpMine()].value, revision: mpRaceRevisions[mpMine()] + 1 });
};
for (const select of mp.r) select.onchange = mpSendRace;
mapSelect.onchange = () => { mpMap = mapSelect.value; };

function mpCancelCountdown(notify = false) {
  const wasCountingDown = mpCountingDown;
  if (notify && mpCountingDown && mpRole === 'host') mpLink?.sendControl({ t: 'cancel-start' });
  clearTimeout(mpCountdownTimer);
  mpCountingDown = false;
  mpLocked = false;
  if (mpRole === 'host' && mpAdmissionLocked && !mpStarted) {
    mpAdmissionLocked = false;
    mpRoom?.setLocked(false).catch(error => mpSay(error.message, 'err'));
  }
  mpUpdateLobby();
  if (wasCountingDown) mpSay('Waiting for all players to be ready.');
}
mp.ready.onchange = () => {
  if (!mpLoadStates[mpMine()].ready || !mpMeshReady()) { mp.ready.checked = false; return; }
  mpSubmit({ t: 'ready', ready: mp.ready.checked, roster: mpRosterVersion, revisions: mpRaceRevisions.slice(0, mpCapacity) });
};

function mpCountdown(n) {
  if (!mpCanStart()) { mpCancelCountdown(true); return; }
  mpCountingDown = true;
  if (n <= LOCK_AT && !mpLocked) {
    mpLocked = true;
    mapSelect.disabled = true;
  }
  mpUpdateLobby();
  if (n <= 0) {
    if (mpRole !== 'host') return;          // the joiner starts on the host's `start`
    // Randomise who starts where. Slot drives both start location and colour, so this
    // stops the host always being top-left in the same colour every game.
    const players = mpPlayers(), starts = pickStartSlots(players.length, mpCapacity);
    const playerSlots = Object.fromEntries(players.map((player, index) => [player, starts[index]]));
    const slots = players.map(player => ({ slot: playerSlots[player], race: resolveRace(+mp.r[player].value) }));
    mpLink.sendControl({ t: 'start', slots, playerSlots, roster: mpRosterVersion, revisions: mpRaceRevisions.slice(0, mpCapacity) });
    mpBoot(slots, playerSlots[0], playerSlots);
    return;
  }
  mpSay(`Starting in ${n}…`, 'ok');
  if (mpRole === 'host') {
    mpLink.sendControl({ t: 'tick', n });
    mpCountdownTimer = setTimeout(() => mpCountdown(n - 1), 1000);
  }
}

// Lobby control messages, shared by the copy-paste (PeerLink) and relay (RelayLink)
// transports since both are just a channel underneath.
function mpLoadState(message) {
  if (!['Waiting', 'Game files', 'Map', 'Engine', 'Verifying', 'Loaded', 'Failed'].includes(message.phase) || !Number.isInteger(message.percent) || message.percent < 0 || message.percent > 100 || !Number.isInteger(message.stagePercent) || message.stagePercent < 0 || message.stagePercent > 100) return null;
  const ready = message.ready === true && message.phase === 'Loaded' && message.percent === 100 && /^[a-f0-9]{14}$/.test(message.mapHash) && /^[a-f0-9]{64}$/.test(message.engineHash) && Array.isArray(message.assetHashes) && message.assetHashes.length === 3 && message.assetHashes.every(hash => /^[a-f0-9]{14}$/.test(hash));
  return { phase: message.phase, percent: message.percent, stagePercent: message.stagePercent, ready, mapHash: message.mapHash, engineHash: message.engineHash, assetHashes: message.assetHashes };
}
function mpOnControl(msg, player) {
  if (!mpRole || mpStarted || !mpMembers[player]) return;
  if (msg.t === 'lobby-chat') { lobbyChat.receive(player, msg.text); return; }
  if (mpRole === 'join') {
    if (player !== 0) return;
    if (msg.t === 'lobby') { mpApplyLobby(msg); return; }
    if (msg.t === 'mesh-signal') { mpAcceptPeerSignal(msg).catch(error => mpPeerFailure(msg.from, error.message)); return; }
    if (msg.t === 'cancel-start') { mpCancelCountdown(); return; }
    if (msg.t === 'tick' && Number.isInteger(msg.n) && msg.n >= 0 && msg.n <= COUNTDOWN) { mpCountdown(msg.n); return; }
    if (msg.t !== 'start' || !mpCanStart() || msg.roster !== mpRosterVersion || !Array.isArray(msg.revisions) || msg.revisions.length !== mpCapacity || !msg.revisions.every((revision, index) => revision === mpRaceRevisions[index])) return;
    const players = mpPlayers();
    if (!Array.isArray(msg.slots) || msg.slots.length !== players.length || !msg.playerSlots || typeof msg.playerSlots !== 'object' || Object.keys(msg.playerSlots).length !== players.length) return;
    if (msg.slots.some(slot => !Number.isInteger(slot.slot) || slot.slot < 0 || slot.slot >= mpCapacity || ![0, 1, 2].includes(slot.race)) || new Set(msg.slots.map(slot => slot.slot)).size !== players.length) return;
    if (new Set(players.map(peer => msg.playerSlots[peer])).size !== players.length || players.some(peer => !msg.slots.some(slot => slot.slot === msg.playerSlots[peer] && (+mp.r[peer].value === -1 || slot.race === +mp.r[peer].value)))) return;
    mpBoot(msg.slots, msg.playerSlots[mpPlayer], msg.playerSlots);
    return;
  }
  if (msg.t === 'mesh-signal') { mpRoutePeerSignal(msg, player); return; }
  if (msg.t === 'mesh-failed') {
    if (Number.isInteger(msg.peer) && msg.peer > 0 && msg.peer !== player && mpMembers[msg.peer] && mpMembers[msg.peer].id === msg.member) mpPeerFailure(player, 'A direct connection between players failed.', msg.peer);
    return;
  }
  if (msg.t === 'mesh') {
    if (!Array.isArray(msg.peers) || msg.peers.length > 7 || msg.peers.some(peer => !Number.isInteger(peer) || peer === player || !mpMembers[peer])) return;
    mpMembers[player].peers = [...new Set(msg.peers)];
  } else if (msg.t === 'loading') {
    const load = mpLoadState(msg);
    if (!load) return;
    mpLoadStates[player] = load;
    if (!load.ready) { mpReadyFlags[player] = false; mpCancelCountdown(true); }
  } else if (msg.t === 'race') {
    if (!RACES.some(race => race.v === msg.race) || !Number.isInteger(msg.revision) || msg.revision <= mpRaceRevisions[player] || msg.revision > 1000000) return;
    mpRaceRevisions[player] = msg.revision; mp.r[player].value = String(msg.race);
    mpReadyFlags.fill(false); mpCancelCountdown(true);
  } else if (msg.t === 'ready') {
    mpReadyFlags[player] = msg.ready === true && mpLoadStates[player].ready && mpMeshReady() && msg.roster === mpRosterVersion && Array.isArray(msg.revisions) && msg.revisions.length === mpCapacity && msg.revisions.every((revision, index) => revision === mpRaceRevisions[index]);
    if (!mpReadyFlags[player]) mpCancelCountdown(true);
  } else return;
  mpPublishLobby();
  if (mpPlayers().every(peer => mpLoadStates[peer].ready) && !mpAllLoaded()) mpSay('Game files or engine differ between players.', 'err');
}

function mpNewMesh(net) {
  const mesh = new net.PeerMesh({
    localSlot: mpPlayer, onControl: mpOnControl,
    onOpen: player => {
      if (mpLink !== mesh || !mpRole || mpStarted) return;
      clearTimeout(mpPeerTimers.get(player)); mpPeerTimers.delete(player);
      if (mpRole === 'host') {
        if (!mpMembers[player]) return;
        mpMembers[player].connected = true;
        if (mpLoadStates[0].phase !== 'Failed') mpSay(`Player ${player + 1} connected.`, 'ok');
      } else if (player === 0 && !mpConnected) {
        mpConnected = true;
        clearTimeout(mpConnectionTimer);
        mpMembers[mpPlayer].connected = true;
        mpEnterLobby();
      }
      mpReportConnections();
    },
    onClose: (player, why) => { if (mpLink === mesh && mpRole && !mpStarted) mpPeerFailure(player, `Direct P2P connection ${why}.`); },
  });
  return mesh;
}
function mpAttachPeer(net, player, member) {
  const record = { link: new net.PeerLink(), member, answered: false, replacing: false };
  mpOffers.set(player, record);
  mpLink.add(player, record.link);
  return record;
}
function mpWatchPeer(player, record) {
  clearTimeout(mpPeerTimers.get(player));
  mpPeerTimers.set(player, setTimeout(() => {
    if (mpOffers.get(player) === record && !mpLink?.connected(player)) mpPeerFailure(player, 'Direct connection failed; these networks may block WebRTC.');
  }, 30000));
}
function mpReportConnections() {
  if (!mpConnected || !mpLink || mpStarted) return;
  const peers = mpPlayers().filter(player => player !== mpPlayer && mpLink.connected(player));
  if (mpRole === 'host') { mpMembers[0].peers = peers; mpPublishLobby(); }
  else mpSubmit({ t: 'mesh', peers });
}
function mpRosterChanged() {
  mpRosterVersion++;
  mpReadyFlags.fill(false);
  mpCancelCountdown(true);
}
async function mpHostOffer(net, player) {
  const record = mpAttachPeer(net, player, null);
  record.replacing = true;
  const offer = await record.link.createOffer({ build: BUILD, map: mpMap, hash: mpExpectedMapHash, capacity: mpCapacity, player });
  return { record, offer };
}
async function mpRefreshSlot(player, why = '') {
  if (mpRole !== 'host' || mpStarted || mpOffers.get(player)?.replacing) return;
  const room = mpRoom, generation = mpSetupGeneration;
  const previous = mpOffers.get(player)?.member ?? null;
  clearTimeout(mpPeerTimers.get(player)); mpPeerTimers.delete(player);
  mpMembers[player] = null; mpReadyFlags[player] = false; mpRaceRevisions[player] = 0;
  mpLoadStates[player] = { phase: 'Waiting', percent: 0, stagePercent: 0, ready: false };
  mp.r[player].value = String(START_RACE);
  mpLink.remove(player); mpOffers.delete(player);
  mpRosterChanged(); mpReportConnections();
  if (why) mpSay(why, 'err');
  const net = await mpNet();
  if (generation !== mpSetupGeneration || room !== mpRoom) return;
  const { record, offer } = await mpHostOffer(net, player);
  if (generation !== mpSetupGeneration || room !== mpRoom || mpOffers.get(player) !== record) return;
  const state = await room.replaceOffer(player, offer, previous);
  record.replacing = false;
  await mpProcessRoom(state);
}
function mpPeerFailure(player, why, other = null) {
  if (!mpRole || mpStarted) return;
  if (mpRole === 'host') {
    if (!mpMembers[player] || player === 0) return;
    const target = other > 0 && mpMembers[other] && mpMembers[other].joined > mpMembers[player].joined ? other : player;
    mpRefreshSlot(target, why).catch(error => mpSay(error.message, 'err'));
  } else if (player === 0) { mpResetRole(); mpSay(why, 'err'); }
  else if (mpMembers[player]) mpSubmit({ t: 'mesh-failed', peer: player, member: mpMembers[player].id });
}
function mpApplyLobby(message) {
  if (!Number.isInteger(message.version) || message.version <= mpLobbyVersion || !Number.isInteger(message.roster) || message.roster < mpRosterVersion || !Array.isArray(message.members) || message.members.length !== mpCapacity) return;
  if (message.members[0]?.id !== 'host' || message.members[mpPlayer]?.id !== mpMembers[mpPlayer]?.id) return;
  const valid = message.members.every((member, player) => !member || (
    typeof member.id === 'string' && (player === 0 ? member.id === 'host' : /^[a-f0-9]{24}$/.test(member.id)) &&
    RACES.some(race => race.v === member.race) && Number.isInteger(member.revision) && member.revision >= 0 && member.revision <= 1000000 &&
    Number.isInteger(member.joined) && member.joined >= 0 && typeof member.connected === 'boolean' &&
    Array.isArray(member.peers) && member.peers.length < mpCapacity && member.peers.every(peer => Number.isInteger(peer) && peer >= 0 && peer < mpCapacity && peer !== player) && mpLoadState(member.load)
  ));
  if (!valid) return;
  const changed = mpRosterVersion !== message.roster;
  mpLobbyVersion = message.version; mpRosterVersion = message.roster;
  for (let player = 0; player < mpCapacity; player++) {
    const member = message.members[player];
    mpMembers[player] = member && { id: member.id, connected: member.connected, peers: member.peers.slice(), joined: member.joined };
    mpReadyFlags[player] = member?.ready === true;
    mpRaceRevisions[player] = member?.revision ?? 0;
    mp.r[player].value = String(member?.race ?? START_RACE);
    mpLoadStates[player] = member ? mpLoadState(member.load) : { phase: 'Waiting', percent: 0, stagePercent: 0, ready: false };
  }
  if (changed || (mpCountingDown && !mpCanStart())) mpCancelCountdown();
  mpUpdateLobby(); mpSyncPeerLinks();
  if (mpPlayers().every(player => mpLoadStates[player].ready) && !mpAllLoaded()) mpSay('Game files or engine differ between players.', 'err');
}
function mpPeerInfo(player) {
  return { build: BUILD, room: mpCode, from: mpPlayer, to: player, member: mpMembers[mpPlayer].id, target: mpMembers[player].id };
}
function mpSyncPeerLinks() {
  if (mpRole !== 'join') return;
  for (const [player, record] of mpOffers) {
    if (player > 0 && mpMembers[player]?.id !== record.member) {
      mpLink.remove(player); mpOffers.delete(player);
      clearTimeout(mpPeerTimers.get(player)); mpPeerTimers.delete(player);
    }
  }
  for (const player of mpPlayers()) if (player > mpPlayer && mpMembers[player].connected && !mpOffers.has(player)) {
    const generation = mpSetupGeneration;
    (async () => {
      const net = await mpNet();
      if (generation !== mpSetupGeneration || !mpMembers[player] || mpOffers.has(player)) return;
      const record = mpAttachPeer(net, player, mpMembers[player].id);
      mpWatchPeer(player, record);
      const signal = await record.link.createOffer(mpPeerInfo(player));
      if (generation !== mpSetupGeneration || mpOffers.get(player) !== record) return;
      mpLink.sendControl({ t: 'mesh-signal', to: player, target: record.member, member: mpMembers[mpPlayer].id, kind: 'offer', signal }, 0);
    })().catch(error => mpPeerFailure(player, error.message));
  }
}
function mpRoutePeerSignal(message, player) {
  if (!mpMembers[player]?.connected || !Number.isInteger(message.to) || message.to <= 0 || message.to === player || !mpMembers[message.to]?.connected || message.member !== mpMembers[player].id || message.target !== mpMembers[message.to].id || !['offer', 'answer'].includes(message.kind) || typeof message.signal !== 'string' || message.signal.length > 24000) return;
  mpLink.sendControl({ t: 'mesh-signal', from: player, target: message.target, member: message.member, kind: message.kind, signal: message.signal }, message.to);
}
async function mpAcceptPeerSignal(message) {
  const player = message.from, generation = mpSetupGeneration;
  if (!Number.isInteger(player) || player <= 0 || player === mpPlayer || !mpMembers[player]?.connected || message.member !== mpMembers[player].id || message.target !== mpMembers[mpPlayer].id || typeof message.signal !== 'string' || message.signal.length > 24000) return;
  const net = await mpNet(), info = await net.unpackSignal(message.signal);
  if (generation !== mpSetupGeneration || info.build !== BUILD || info.room !== mpCode || info.from !== player || info.to !== mpPlayer || info.member !== message.member || info.target !== message.target) return;
  if (message.kind === 'offer' && player < mpPlayer && !mpOffers.has(player)) {
    const record = mpAttachPeer(net, player, message.member);
    mpWatchPeer(player, record);
    const { answer } = await record.link.acceptOffer(message.signal, mpPeerInfo(player));
    if (generation !== mpSetupGeneration || mpOffers.get(player) !== record) return;
    mpLink.sendControl({ t: 'mesh-signal', to: player, target: message.member, member: message.target, kind: 'answer', signal: answer }, 0);
  } else if (message.kind === 'answer' && player > mpPlayer) {
    const record = mpOffers.get(player);
    if (record?.member === message.member && !record.answered) { record.answered = true; await record.link.acceptAnswer(message.signal); }
  }
}
async function mpProcessRoom(state) {
  if (!mpRoom || mpRole !== 'host' || mpStarted || !Number.isInteger(state.version) || state.version < mpServerVersion) return;
  mpServerVersion = state.version;
  const room = mpRoom, generation = mpSetupGeneration;
  const net = await mpNet();
  if (generation !== mpSetupGeneration || room !== mpRoom) return;
  for (const member of state.members) {
    const record = mpOffers.get(member.slot);
    if (!record || record.replacing) continue;
    if (mpMembers[member.slot]?.id !== member.id) {
      record.member = member.id;
      mpMembers[member.slot] = { id: member.id, connected: false, peers: [], joined: mpRosterVersion + 1 };
      mpRosterChanged(); mpPublishLobby(); mpWatchPeer(member.slot, record);
    }
    if (member.answer && !record.answered) {
      record.answered = true;
      const info = await net.unpackSignal(member.answer);
      if (generation !== mpSetupGeneration || room !== mpRoom || mpOffers.get(member.slot) !== record) return;
      if (info.build !== BUILD || info.player !== member.slot || info.member !== member.id) { await mpRefreshSlot(member.slot, 'A joining player has a different game version.'); continue; }
      await record.link.acceptAnswer(member.answer);
    }
  }
  for (let player = 1; player < mpCapacity; player++) {
    if (mpOffers.get(player)?.replacing) continue;
    if ((mpMembers[player] && !state.members.some(member => member.slot === player)) || state.unavailable.includes(player)) await mpRefreshSlot(player);
  }
}

mp.host.onclick = () => {
  if (!coarsePointer()) return hostGame();
  $('mp-host-confirm').hidden = false;
  $('mp-setup').hidden = true;
  mapSelect.focus({preventScroll:true});
};
$('mp-map-back').onclick = () => selectGameMode(false, true);
$('mp-map-create').onclick = () => hostGame();
async function hostGame() {
  if (!mpSetRole('host')) return;         // guard *before* awaiting, or a second click slips in
  const generation = mpSetupGeneration;
  let room = null;
  mpShow(mp.cancel, true);
  try {
    const net = await mpNet();
    if (generation !== mpSetupGeneration) return;
    room = mpRoom = new net.RoomSetup();
    mpMap = mapSelect.value;
    mpCapacity = MAPS.find(map => map.file === mpMap)?.starts;
    if (!Number.isInteger(mpCapacity) || mpCapacity < 2 || mpCapacity > 8) throw new Error('This map does not support multiplayer.');
    mapSelect.disabled = true;
    mpSay('Preparing game code...');
    const hash = await mapHash(mpMap);
    if (room !== mpRoom) return;
    mpExpectedMapHash = hash;
    mpPlayer = 0; mpMembers[0] = { id: 'host', connected: true, peers: [], joined: 0 };
    mpLink = mpNewMesh(net);
    const prepared = await Promise.all(Array.from({ length: mpCapacity - 1 }, (_, index) => mpHostOffer(net, index + 1)));
    if (room !== mpRoom) return;
    const code = await room.create(prepared.map(value => value.offer));
    if (room !== mpRoom) return;
    for (const value of prepared) value.record.replacing = false;
    mpCode = code; mpConnected = true;
    mpEnterLobby();
    mp.shareHint.textContent = 'Game Code';
    mp.out.value = code;
    const expiry = () => {
      if (mpServerVersion > 0) return;
      const remaining = Math.max(0, Math.ceil((room.expiresAt - Date.now()) / 1000));
      mp.expires.textContent = `Expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
    };
    expiry(); mpExpiryTimer = setInterval(expiry, 1000);
    while (room === mpRoom && !mpStarted) await mpProcessRoom(await room.poll(mpServerVersion));
  } catch (e) { if (generation === mpSetupGeneration && (!room || room === mpRoom)) { mpResetRole(); mpSay(e.message, 'err'); } }
};

// A direct connection has a bounded setup time; there is no automatic relay fallback.
function mpAwaitConnection() {
  if (mpConnected) return;
  mpSay('Connecting directly...', 'ok');
  clearTimeout(mpConnectionTimer);
  mpConnectionTimer = setTimeout(() => {
    if (mpConnected) return;
    mpResetRole();
    mpSay('Direct P2P connection failed. The networks may block WebRTC; no relay is enabled.', 'err');
  }, 30000);
}

// The joiner exchanges the answer through the server rather than pasting a response.
async function mpAcceptInvite(code) {
  if (mpRole === 'host') return;          // can't join your own game
  if (!mpRole) mpSetRole('join');
  const generation = mpSetupGeneration;
  code = code.trim();
  if (!/^\d{8}$/.test(code)) { mpSay('Enter an eight-digit game code.', 'err'); return; }
  mp.accept.disabled = true;
  mp.inInvite.readOnly = true;
  const net = await mpNet();
  if (generation !== mpSetupGeneration) return;
  const room = mpRoom = new net.RoomSetup();
  mpSay('Checking the map…');
  const offer = await room.join(code);
  if (room !== mpRoom) return;
  const info = await net.unpackSignal(offer);
  if (info.build !== BUILD) throw new Error('Game versions differ. Both players should reload.');
  // Same terrain, verified by content — not by filename.
  mpMap = info.map || MAP_LOCAL;
  if (!MAPS.some(map => map.file === mpMap)) throw new Error('The host selected an unsupported map.');
  // The lobby uses mpMap. Leave the hidden solo setup intact when joining.
  if ([...mapSelect.options].some(option => option.value === mpMap && option.disabled))
    throw new Error('The host selected an unavailable map.');
  mapSelect.disabled = true;
  if (!/^[a-f0-9]{14}$/.test(info.hash)) throw new Error('Invalid host map fingerprint.');
  mpExpectedMapHash = info.hash;
  mpCapacity = MAPS.find(map => map.file === mpMap).starts;
  if (info.capacity !== mpCapacity || !Number.isInteger(room.slot) || room.slot < 1 || room.slot >= mpCapacity || info.player !== room.slot || !/^[a-f0-9]{24}$/.test(room.member)) throw new Error('Invalid map player reservation.');
  mpCode = code; mpPlayer = room.slot;
  mpMembers[0] = { id: 'host', connected: true, peers: [mpPlayer], joined: 0 };
  mpMembers[mpPlayer] = { id: room.member, connected: false, peers: [0], joined: 0 };
  if (room !== mpRoom) return;
  mpLink = mpNewMesh(net);
  const record = mpAttachPeer(net, 0, 'host');
  const { answer } = await record.link.acceptOffer(offer, { build: BUILD, player: mpPlayer, member: room.member });
  if (room !== mpRoom) return;
  await room.sendAnswer(answer);
  mpAwaitConnection();
}

mp.join.onclick = () => {
  if (!mpSetRole('join')) return;
  mapSelect.disabled = true;      // the host chooses the map; yours is set from the invite
  mpShow(mp.stepInvite, true);
  mpShow(mp.cancel, true);
  mp.inInvite.focus();
  mpSay('');
};

mp.accept.onclick = () => {
  if (mp.accept.disabled) return;
  const generation = mpSetupGeneration;
  mpAcceptInvite(mp.inInvite.value).catch(e => {
    if (generation !== mpSetupGeneration) return;
    mpResetRole(); mpSay(e.message, 'err');
  });
};
mp.start.onclick = async () => {
  if (mpRole !== 'host' || !mpCanStart() || mpCountingDown || mpSealing) return;
  const room = mpRoom, generation = mpSetupGeneration;
  mpSealing = true; mpUpdateLobby();
  try {
    const state = await room.setLocked(true);
    if (generation !== mpSetupGeneration || room !== mpRoom) return;
    mpAdmissionLocked = true;
    await mpProcessRoom(state);
    if (mpCanStart()) mpCountdown(COUNTDOWN);
    else mpCancelCountdown(true);
  } catch (error) { if (generation === mpSetupGeneration) { mpCancelCountdown(true); mpSay(error.message, 'err'); } }
  finally { if (generation === mpSetupGeneration) { mpSealing = false; mpUpdateLobby(); } }
};

mp.copy.onclick = async () => {
  try { await navigator.clipboard.writeText(mp.out.value); mpSay('Copied to clipboard.', 'ok'); }
  catch { mp.out.select(); mpSay('Press Cmd/Ctrl+C to copy.'); }
};
mp.cancel.onclick = () => { mpResetRole(); mpSay('Game setup cancelled.'); };
mp.inInvite.addEventListener('keydown', event => { if (event.key === 'Enter' && !mp.accept.disabled) mp.accept.click(); });
addEventListener('pagehide', () => { mpRoom?.close(); mpLink?.close(); });
