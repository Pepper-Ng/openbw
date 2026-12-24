export const shortcuts = await import('./hotkeys.js' + new URL(import.meta.url).search);
const { createTouchMenus } = await import('./touch-menus.js' + new URL(import.meta.url).search);
const { createDeckEditor, validateDecks } = await import('./gameplay-ui.js' + new URL(import.meta.url).search);
const tapProfiles = {
  balanced: { scvTap: 'repair', mechanical: 'inherit', resume: 'select', heal: 'select', board: 'select',
    friendly: 'select', resource: 'gather', groundTap: 'move' },
  assisted: { scvTap: 'repair', mechanical: 'repair', resume: 'resume', heal: 'heal', board: 'enter',
    friendly: 'select', resource: 'gather', groundTap: 'attack-move' },
  explicit: { scvTap: 'select', mechanical: 'select', resume: 'select', heal: 'select', board: 'select',
    friendly: 'select', resource: 'select', groundTap: 'move' },
};
const { classicHudActive, classicHudMetrics } = await import('./classic-hud.js' + new URL(import.meta.url).search);
export const UI_OPTIONS_KEY = 'openbw-interface-v1';
export const DEFAULT_UI_OPTIONS = Object.freeze({
  input: 'auto', commands: 'auto', layout: 'adaptive', buildings: 'auto',
  unavailable: 'auto', scale: 100, objectives: 'collapsed', pause: 'auto',
  sound: 'menu', fullscreen: 'menu', minimap: 100, appearance: 'standard',
  volume: 100, effects: 100, narration: 100,
  placement: 'camera', groundTap: 'move',
  portraitSize: 'balanced', landscapeSize: 'balanced', hand: 'right', quick: 'on',
  buildDock: 'beside', buildLabels: 'auto', objectiveButton: 'right', touchFavorite: 'none',
  ...tapProfiles.balanced, workerAction: 'attack', holdDetails: 'on', holdMs: 350, haptics: 'off', wake: 'off',
  layouts: Object.freeze({}), radius: '0', armyPriority: 'off', repeatBuild: 'off', returnSelection: 'off',
  groupCount: '3', production: 'off', grid: 'off', lens: 'off', idleAssist: 'off',
  eventCamera: 'off', briefingStart: 'pause',
  dialogue: 'auto', tips: 'on',
  hud: 'compact', portraits: 'static', briefingPortraits: 'auto',
  touchHud: 'compact', consoleButtons: 'icons', touchPortrait: 'static',
  consoleHeight: 'balanced', consoleVisibility: 'always', gameInset: 'off', menuInset: 'on',
  edgeSpeed: '16', sensitivity: '100', middlePan: 'on', bars: 'selected', workers: 'menu',
  groups: 'menu', labels: 'both', selectionScale: '100', textScale: '100', commandScale: '100',
  wireHealth: 'off', panelSide: 'right', saveIndicator: 'pulse', notificationTime: '2200',
  notificationPosition: 'top', tooltipDelay: '0', palette: 'standard', frameLimit: '0', resolution: '0', diagnostics: 'off', elapsed: 'off',
  hotkeys: Object.freeze({ profile: 'classic', bindings: Object.freeze({}) }),
});

const choices = {
  input: ['auto', 'touch', 'mouse'],
  commands: ['auto', 'contextual', 'full'],
  layout: ['adaptive', 'grid'],
  buildings: ['auto', 'strip', 'split'],
  unavailable: ['auto', 'hide', 'show'],
  objectives: ['expanded', 'collapsed', 'menu'],
  pause: ['auto', 'pinned', 'menu'],
  sound: ['pinned', 'menu'],
  fullscreen: ['pinned', 'menu'],
  appearance: ['standard', 'contrast'],
  placement: ['outline', 'camera'],
  groundTap: ['move', 'attack-move'],
  hud: ['compact', 'classic'],
  touchHud: ['compact', 'classic'], consoleButtons: ['icons', 'actions'],
  touchPortrait: ['hidden', 'static', 'archive', 'radio'],
  consoleHeight: ['low', 'balanced', 'large'], consoleVisibility: ['always', 'selected'],
  gameInset: ['off', 'on'], menuInset: ['off', 'on'],
  portraits: ['static', 'archive', 'radio'],
  briefingPortraits: ['auto', 'archive', 'static'],
  edgeSpeed: ['0', '8', '16', '24', '32'], sensitivity: ['50', '75', '100', '125', '150', '200'],
  middlePan: ['on', 'off'], bars: ['selected', 'damaged', 'all'], workers: ['menu', 'pinned'],
  groups: ['menu', 'pinned'], labels: ['both', 'icons', 'text', 'adaptive'], selectionScale: ['100', '125', '150'],
  portraitSize: ['small', 'balanced', 'large'], landscapeSize: ['small', 'balanced', 'large'],
  buildDock: ['beside', 'above'], buildLabels: ['auto', 'names', 'icons'], objectiveButton: ['right', 'toolbar'],
  touchFavorite: ['none', 'queue', 'details', 'groups', 'log', 'hide', 'army', 'worker', 'follow', 'clear'],
  mechanical: ['inherit','repair','select','follow'], resume: ['select','resume'], heal: ['select','heal','follow'],
  board: ['select','enter'], friendly: ['select','follow'], resource: ['gather','select','move'],
  groupCount: ['3','5','10'], radius: ['0','6','12'], briefingStart: ['play','pause','skip'],
  ...Object.fromEntries(['armyPriority','repeatBuild','returnSelection','production','grid','lens','idleAssist','eventCamera']
    .map(key => [key, ['off', 'on']])),
  hand: ['left', 'right'], quick: ['on', 'off'], scvTap: ['repair', 'enter', 'select'],
  workerAction: ['attack', 'repair', 'gather', 'move'], holdDetails: ['on', 'off'],
  haptics: ['on', 'off'], wake: ['on', 'off'], dialogue: ['auto', 'compact', 'full', 'audio'], tips: ['on', 'off'],
  textScale: ['100', '115', '130'], commandScale: ['90', '100', '115', '130'], wireHealth: ['on', 'off'],
  panelSide: ['right', 'left'], saveIndicator: ['pulse', 'quiet'], notificationTime: ['1200', '2200', '4000'],
  notificationPosition: ['top', 'bottom'], tooltipDelay: ['0', '250', '500'], palette: ['standard', 'accessible'],
  frameLimit: ['0', '30', '60', '90'], diagnostics: ['off', 'on'], elapsed: ['off', 'on'],
  resolution: ['0', '720', '1080', '1440'],
};

export function validateUIOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid interface options.');
  if (value.gameInset === undefined && value.minimapInset !== undefined)
    value = {...value, gameInset: value.minimapInset};
  const result = { ...DEFAULT_UI_OPTIONS };
  if (value.holdMs !== undefined) {
    if (!Number.isInteger(value.holdMs) || value.holdMs < 150 || value.holdMs > 500 || value.holdMs % 50)
      throw new Error('Long press must be between 150 and 500 ms in steps of 50 ms.');
    result.holdMs = value.holdMs;
  }
  for (const [key, values] of Object.entries(choices)) {
    if (value[key] !== undefined) {
      if (!values.includes(value[key])) throw new Error(`Invalid interface option: ${key}.`);
      result[key] = value[key];
    }
  }
  for (const [key, minimum, maximum] of [['scale', 75, 150], ['minimap', 50, 200],
    ['volume', 0, 100], ['effects', 0, 100], ['narration', 0, 100]]) {
    if (value[key] !== undefined) {
      if (!Number.isInteger(value[key]) || value[key] < minimum || value[key] > maximum)
        throw new Error(`${key} must be between ${minimum}% and ${maximum}%.`);
      result[key] = value[key];
    }
  }
  result.hotkeys = shortcuts.validateHotkeys(value.hotkeys);
  result.layouts = validateDecks(value.layouts);
  return result;
}

export function resolveUIOptions(value, coarse, width = 0, height = 0) {
  const options = validateUIOptions(value);
  const classic = classicHudActive(options, coarse, width, height);
  const classicTouch = coarse && width > height && height > 0 && options.touchHud === 'classic';
  const traditional = classic || classicTouch;
  return {
    ...options,
    classic, classicTouch,
    mirrored: coarse && options.hand === 'left',
    phone: coarse && Math.min(width, height) < 600,
    dialogue: options.dialogue === 'auto' ? (coarse && Math.min(width, height) < 600 ? 'compact' : 'full') : options.dialogue,
    layout: traditional ? 'grid' : options.layout,
    commands: traditional ? 'full' : options.commands === 'auto' ? (coarse ? 'contextual' : 'full') : options.commands,
    buildings: traditional ? 'split' : options.buildings === 'auto' ? (coarse ? 'strip' : 'split') : options.buildings,
    unavailable: options.unavailable === 'auto' ? (coarse && !classicTouch ? 'hide' : 'show') : options.unavailable,
    pause: options.pause === 'auto' ? 'pinned' : options.pause,
  };
}

export function readUIOptions(storage) {
  const text = storage.getItem(UI_OPTIONS_KEY);
  const record = text === null ? { version: 1, options: {} } : JSON.parse(text);
  if (!record || record.version !== 1) throw new Error('Unsupported interface options version.');
  const options = validateUIOptions(record.options);
  if (!record.options.hotkeys) {
    const legacy = storage.getItem('openbw-alt-esc');
    if (legacy) options.hotkeys.bindings['global:alternate-cancel'] = shortcuts.validateChord(legacy);
  }
  return options;
}

export function writeUIOptions(storage, options) {
  const validated = validateUIOptions(options);
  storage.setItem(UI_OPTIONS_KEY, JSON.stringify({ version: 1, options: validated }));
  return validated;
}

export function actionButtonSize(options, coarse, width, height = width) {
  const columns = options.layout === 'grid' || options.buildings === 'split' ? 3 : 2;
  const available = Math.max(44, Math.floor((width - 40 - (columns - 1) * 4) / columns));
  const edge = Math.min(width, height);
  const preset = width > height ? options.landscapeSize : options.portraitSize;
  const base = !coarse ? 56 : edge >= 600 ? 64 : Math.max(48, Math.min(60, Math.round(edge * .14)));
  const offset = !coarse ? 0 : preset === 'large' ? 8 : preset === 'small' ? -8 : 0;
  const requested = Math.round((base + offset) * options.scale / 100 * (Number(options.commandScale || 100) / 100));
  const ceiling = coarse ? Math.max(44, Math.floor((edge - 36) / 4)) : available;
  return Math.min(available, ceiling, Math.max(coarse ? 44 : 36, requested));
}

export function resourceFontSize(options, width) {
  const baseline = Math.max(14, Math.min(16, 14 + (width - 320) / 140));
  return Math.round(baseline * (1 + (options.scale - 100) / 200) * 10) / 10;
}

export function minimapSize(options, coarse, width, height) {
  const edge = Math.min(width, height);
  const baseline = coarse ? Math.max(96, Math.min(144, edge * .28))
    : Math.max(128, Math.min(192, edge * .22));
  return Math.round(Math.max(48, Math.min(edge * .45, baseline * options.minimap / 100)));
}

export function createGameMenu(onShow = () => {}, onVisibilityChange = () => {}) {
  const $ = id => document.getElementById(id);
  const panel = $('settings'), opener = $('settingsbtn'), content = $('settings-content');
  const titles = { root: 'Game menu', objectives: 'Objectives', save: 'Save game', controls: 'Controls', gestures: 'Touch controls', more: 'Game settings', log: 'Messages' };
  let page = 'root';
  const setOpen = open => {
    if (open === (panel.style.display === 'flex')) return;
    panel.style.display = open ? 'flex' : 'none';
    opener.setAttribute('aria-expanded', String(open));
    onVisibilityChange(open);
  };
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) opener.focus();
  };
  const show = (next = 'root') => {
    if (!Object.hasOwn(titles, next)) throw new Error(`Unknown game menu page: ${next}`);
    if ((next === 'objectives' && $('menu-objectives').hidden) || (next === 'save' && $('menu-save').hidden)) next = 'root';
    page = next;
    for (const section of panel.querySelectorAll('[data-menu-page]')) section.hidden = section.dataset.menuPage !== page;
    $('settings-title').textContent = titles[page];
    $('settings-back').hidden = page === 'root';
    panel.dataset.page = page;
    setOpen(true);
    content.scrollTop = 0;
    onShow();
    if (page === 'objectives') $('mission-objectives').open = true;
    if (page === 'log') content.scrollTop = content.scrollHeight;
    (page === 'root' ? $('settings-close') : $('settings-back')).focus({ preventScroll: true });
  };
  const back = () => {
    if (page === 'root') close(true);
    else {
      const previous = page;
      show(previous === 'gestures' ? 'controls' : 'root');
      panel.querySelector(`[data-menu-open="${previous}"]:not([hidden])`)?.focus({ preventScroll: true });
    }
  };
  for (const button of panel.querySelectorAll('[data-menu-open]')) {
    button.addEventListener('click', event => { event.stopPropagation(); show(button.dataset.menuOpen); });
  }
  $('settings-close').onclick = () => close(true);
  $('settings-back').onclick = back;
  opener.setAttribute('aria-controls', 'settings');
  opener.setAttribute('aria-expanded', 'false');
  panel.addEventListener('keydown', event => {
    if (event.code === 'Escape') { event.preventDefault(); event.stopPropagation(); back(); }
    if (event.key !== 'Tab') return;
    const controls = [...panel.querySelectorAll('button, input, select, [tabindex]')]
      .filter(element => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length);
    if (!controls.length) return;
    const target = event.shiftKey && document.activeElement === controls[0] ? controls.at(-1)
      : !event.shiftKey && document.activeElement === controls.at(-1) ? controls[0] : null;
    if (target) { event.preventDefault(); target.focus(); }
  });
  document.addEventListener('click', event => {
    if (event.target !== opener && !opener.contains(event.target) && !panel.contains(event.target)) close();
  });
  return {
    get isOpen() { return panel.style.display === 'flex'; },
    get page() { return page; },
    show, close, back,
    toggle() { if (this.isOpen) close(true); else show(); },
    refresh() {
      if ((page === 'objectives' && $('menu-objectives').hidden) || (page === 'save' && $('menu-save').hidden))
        if (this.isOpen) show();
    },
  };
}

export function createInterfaceOptions() {
  const $ = id => document.getElementById(id);
  const dialog = $('interface-options');
  const form = $('interface-options-form');
  const status = $('interface-options-status');
  const media = matchMedia('(pointer: coarse)');
  const nativeMenus = !!document.documentElement.dataset.gameViewport;
  if (nativeMenus) {
    form.querySelector('[data-preference="menuInset"]').closest('label').hidden = true;
    $('notch-hint').textContent = 'Chrome fits menus to the safe area. Screen edge requests full width for landscape play. Commands stay clear of the notch.';
  }
  const touchMenus = createTouchMenus(dialog, media);
  const compact = matchMedia('(max-width: 600px), (pointer: coarse) and (max-height: 600px)');
  const listeners = new Set();
  let saved, current, previousFocus, hooks = {}, lastObjectives, missionActive = false;
  try { saved = readUIOptions(localStorage); }
  catch (error) {
    saved = validateUIOptions({});
    status.textContent = `Saved interface options could not be loaded. Defaults are active. ${error.message}`;
    console.error('Cannot load interface options:', error);
    $('options-notice').hidden = false;
  }
  current = validateUIOptions(saved);
  const renderDeck = createDeckEditor({
    get: () => current,
    change(layouts) { current = validateUIOptions({ ...current, layouts }); apply(); },
  });
  const editor = shortcuts.createHotkeyEditor({
    dialog, getSettings: () => current.hotkeys,
    setSettings(value) { current = validateUIOptions({ ...current, hotkeys: value }); apply(); },
    getLive: () => hooks.shortcuts?.() || { rows: [], visible: [] },
  });

  // Pointer movement and rendering read the resolved preferences many times per frame.
  let activeOptions;
  const resolved = () => activeOptions;
  let resourceLayout = '';
  const refreshHUD = () => {
    const timer = $('mission-countdown');
    const hasTimer = !!timer && !timer.hidden && !$('mission-hud').hidden;
    const resourceBounds = $('resources').getBoundingClientRect();
    const controls = $('topbar').getBoundingClientRect();
    const signature = [innerWidth, innerHeight, current.scale, hasTimer, controls.right, controls.bottom,
      resourceBounds.right, resourceBounds.bottom, resourceBounds.width, resourceBounds.height, $('resources').textContent].join(':');
    if (signature === resourceLayout) return;
    resourceLayout = signature;
    document.body.classList.toggle('has-mission-timer', hasTimer);
    const timerWidth = Math.max(80, Math.min(136, innerWidth - 224));
    document.body.style.setProperty('--timer-width', `${timerWidth}px`);
    document.body.style.setProperty('--resource-font', `${resourceFontSize(current, innerWidth)}px`);
    const edge = $('topbar').getBoundingClientRect().right;
    const right = parseFloat(getComputedStyle($('resources')).right);
    const room = hasTimer ? innerWidth / 2 - timerWidth / 2 - right - 8 : innerWidth - edge - right - 8;
    document.body.style.setProperty('--resources-room', `${Math.max(60, room)}px`);
    document.body.style.setProperty('--resources-bottom', `${$('resources').getBoundingClientRect().bottom + 8}px`);
    document.body.style.setProperty('--toolbar-bottom', `${$('topbar').getBoundingClientRect().bottom + 6}px`);
  };
  const apply = () => {
    activeOptions = resolveUIOptions(current, media.matches, innerWidth, innerHeight);
    const options = activeOptions;
    const body = document.body;
    for (const button of form.querySelectorAll('[data-tap-profile]'))
      button.ariaPressed = String(Object.entries(tapProfiles[button.dataset.tapProfile]).every(([key,value]) => options[key] === value));
    body.dataset.commands = options.commands;
    body.dataset.commandLayout = options.layout;
    body.dataset.buildings = options.buildings;
    body.dataset.objectives = options.objectives;
    body.dataset.pause = options.pause;
    body.dataset.appearance = options.appearance;
    body.dataset.hand = options.mirrored ? 'left' : 'right';
    body.dataset.gameInset = options.gameInset;
    body.dataset.menuInset = nativeMenus ? 'on' : options.menuInset;
    body.dataset.dialogue = options.dialogue;
    body.classList.toggle('phone', options.phone);
    $('touch-tools').hidden = !media.matches || options.quick !== 'on';
    body.dataset.buildDock = options.buildDock;
    body.dataset.buildLabels = options.buildLabels;
    body.dataset.objectiveButton = options.objectiveButton;
    form.querySelector('[data-preference="objectiveButton"]').closest('label').hidden = options.objectives === 'menu';
    $('touch-objectives').hidden = !media.matches || !missionActive || options.objectives === 'menu' || options.objectiveButton !== 'toolbar';
    $('menu-log').hidden = !media.matches || !missionActive;
    $('quick-log').hidden = !missionActive;
    $('scv-help').textContent = {
      repair: 'Tap to repair. Hold to board if there’s room.',
      enter: 'Tap to board if possible, otherwise repair. Hold to repair instead.',
      select: 'Tap to select your damaged unit. Hold to repair or use the Repair command.',
    }[options.scvTap];
    body.dataset.labels = options.classic ? 'icons' : options.labels;
    body.dataset.palette = options.palette;
    body.dataset.wireHealth = options.wireHealth;
    body.dataset.panelSide = !options.classic && !media.matches && innerWidth >= 960 ? options.panelSide : 'right';
    body.dataset.notice = options.notificationPosition;
    body.style.setProperty('--command-scale', Number(options.commandScale) / 100);
    body.style.setProperty('--text-scale', Number(options.textScale) / 100);
    body.style.setProperty('--wire-size', `${Math.round(44 * Number(options.selectionScale) / 100)}px`);
    for (const key of ['labels', 'panelSide', 'selectionScale', 'commandScale'])
      form.querySelector(`[data-preference="${key}"]`).disabled = options.classic || (key === 'panelSide' && (media.matches || innerWidth < 960));
    $('resolved-input').textContent = current.input === 'auto'
      ? `Automatic follows your input. Primary device: ${media.matches ? 'touch' : 'mouse and keyboard'}.`
      : `Using ${current.input === 'touch' ? 'touch' : 'mouse and keyboard'} controls.`;
    $('resolved-actions').textContent = options.classicTouch
      ? 'Classic Touch shows the full command card. Your custom layouts and building strip apply to Compact.'
      : options.classic
      ? 'Classic controls the layout below. Switch to Compact on the HUD tab to edit it.'
      : `${options.commands === 'full' ? 'Full actions' : 'Contextual essentials'} · ${options.buildings === 'strip' ? 'Building strip' : 'Separate building grids'}`;
    body.classList.toggle('classic-hud', options.classic);
    body.classList.toggle('classic-touch', options.classicTouch);
    $('classic-console').classList.toggle('classic-icons', options.classicTouch &&
      options.consoleButtons === 'icons' && options.labels !== 'text');
    const classic = classicHudMetrics(current, innerHeight);
    body.style.setProperty('--classic-height', `${classic.height}px`);
    body.style.setProperty('--classic-scale', classic.scale);
    $('classic-console').hidden = !options.classic && !options.classicTouch;
    for (const key of ['commands', 'layout', 'buildings'])
      form.querySelector(`[data-preference="${key}"]`).disabled = options.classic || options.classicTouch;
    $('deck-editor').hidden = options.classicTouch;
    $('touch-console-options').hidden = current.touchHud !== 'classic';
    $('touch-console-hint').textContent = options.classicTouch
      ? 'Tap or drag the minimap to pan. Tap it with an order active to target. Hold a command for details.'
      : 'Classic Touch is optional and landscape only. Portrait always uses Compact.';
    $('portrait-option').hidden = !options.classic;
    $('portrait-status').hidden = options.briefingPortraits === 'static' && (!options.classic || options.portraits !== 'archive') &&
      (!options.classicTouch || options.touchPortrait !== 'archive');
    $('classic-hud-hint').textContent = current.hud !== 'classic' ? ''
      : options.classic ? 'Classic uses a 3x3 command card and separate Basic/Advanced build menus. Animated portraits respond to selections and orders.'
        : 'Classic is saved for desktop viewports of at least 960 x 640. The compact HUD remains active on smaller or touch screens.';
    const soundDock = options.sound === 'pinned' ? $('topbar') : $('sound-dock');
    if ($('mute').parentElement !== soundDock) soundDock.append($('mute'));
    const fullDock = options.fullscreen === 'pinned' ? $('topbar') : $('fullscreen-dock');
    if ($('opt-fullscreen').parentElement !== fullDock) fullDock.append($('opt-fullscreen'));
    const objectivesDock = options.objectives === 'menu' ? $('settings-objectives') : $('hud-objectives-dock');
    if ($('mission-objectives').parentElement !== objectivesDock) objectivesDock.append($('mission-objectives'));
    $('settings-objectives').hidden = !missionActive || options.objectives !== 'menu';
    $('menu-objectives').hidden = !missionActive || options.objectives !== 'menu';
    touchMenus.sync(options);
    body.style.setProperty('--ui-scale', options.scale / 100);
    const size = actionButtonSize(options, media.matches, innerWidth, innerHeight);
    $('touch-size-hint').textContent = `Target: ${size} px (minimum 44). UI size and command scale affect both orientations.`;
    body.style.setProperty('--action-size', `${size}px`);
    body.style.setProperty('--action-icon', `${Math.round(size * .55)}px`);
    refreshHUD();
    if (lastObjectives !== options.objectives) {
      $('mission-objectives').open = options.objectives !== 'collapsed';
      lastObjectives = options.objectives;
    }
    for (const listener of listeners) listener(options);
  };
  const updateOutputs = () => {
    for (const range of form.querySelectorAll('input[type="range"][data-preference]')) {
      const text = range.dataset.preference === 'holdMs' ? `${range.value} ms` : `${range.value}%`;
      range.previousElementSibling.querySelector('output').value = text;
      range.setAttribute('aria-valuetext', text);
    }
  };
  const populate = () => {
    for (const control of form.querySelectorAll('[data-preference]'))
      control.value = current[control.dataset.preference];
    updateOutputs();
    editor.render();
    renderDeck();
  };
  for (const button of form.querySelectorAll('[data-tap-profile]')) {
    button.onclick = () => {
      current = validateUIOptions({ ...current, ...tapProfiles[button.dataset.tapProfile] });
      populate();
      apply();
    };
  }
  const close = () => {
    editor.cancelCapture();
    current = validateUIOptions(saved);
    apply();
    dialog.close();
    hooks.close?.();
    const visible = element => element?.getClientRects().length && element.matches('button, a, input, select, textarea, [tabindex]');
    const target = [previousFocus, $('settingsbtn'),
      document.querySelector('#start-navigation [data-options-open]')].find(visible);
    target?.focus();
  };
  const open = () => {
    if (dialog.open) return;
    current = validateUIOptions(saved);
    if (compact.matches && dialog.dataset.page === 'hotkeys') $('tab-controls').click();
    populate();
    previousFocus = document.activeElement;
    hooks.open?.();
    touchMenus.open();
    dialog.showModal();
  };
  for (const button of document.querySelectorAll('[data-options-open]')) {
    button.addEventListener('click', event => { event.stopPropagation(); open(); });
  }
  for (const button of dialog.querySelectorAll('[data-options-tab]')) {
    button.onclick = () => {
      if (button.dataset.optionsTab !== 'hotkeys') editor.cancelCapture();
      for (const tab of dialog.querySelectorAll('[data-options-tab]')) {
        const selected = tab === button;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        $(`options-${tab.dataset.optionsTab}`).hidden = !selected;
      }
      dialog.dataset.page = button.dataset.optionsTab;
      $('options-back').hidden = !compact.matches || button.dataset.optionsTab !== 'hotkeys';
      $('interface-options-title').textContent = compact.matches && button.dataset.optionsTab === 'hotkeys'
        ? 'Keyboard shortcuts' : 'Interface Options';
      const content = dialog.querySelector('.options-content');
      content.scrollTop = 0;
      dialog.querySelector('.options-panels').scrollTop = 0;
      touchMenus.tab();
      editor.render();
    };
    button.addEventListener('keydown', event => {
      const tabs = [...dialog.querySelectorAll('[data-options-tab]')].filter(tab => tab.getClientRects().length);
      let next;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (tabs.indexOf(button) + 1) % tabs.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (tabs.indexOf(button) + tabs.length - 1) % tabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = tabs.length - 1;
      else return;
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    });
  }
  $('options-keyboard').onclick = () => { $('tab-hotkeys').click(); $('hotkey-search').focus(); };
  $('options-back').onclick = () => { $('tab-controls').click(); $('options-keyboard').focus(); };
  compact.addEventListener('change', () => {
    const tab = dialog.querySelector('[data-options-tab][aria-selected="true"]');
    if (tab) tab.click();
  });
  form.addEventListener('input', event => {
    const control = event.target.closest('[data-preference]');
    if (!control) return;
    current = validateUIOptions({
      ...current, [control.dataset.preference]: control.type === 'range' ? Number(control.value) : control.value,
    });
    updateOutputs();
    if (['workerAction','groundTap'].includes(control.dataset.preference)) renderDeck();
    if (control.closest('#options-audio')) {
      activeOptions = { ...activeOptions, [control.dataset.preference]: Number(control.value) };
      hooks.volume?.();
      return;
    }
    apply();
    editor.render();
  });
  for (const button of dialog.querySelectorAll('[data-scale]')) {
    button.onclick = () => {
      current.scale = Number(button.dataset.scale);
      populate();
      apply();
    };
  }
  $('options-reset').onclick = () => {
    editor.cancelCapture();
    const tab = dialog.querySelector('[role="tabpanel"]:not([hidden])');
    if (tab.id === 'options-hotkeys') current.hotkeys = shortcuts.validateHotkeys();
    if (tab.id === 'options-actions') current.layouts = {};
    for (const control of tab.querySelectorAll('[data-preference]')) {
      const key = control.dataset.preference;
      current[key] = DEFAULT_UI_OPTIONS[key];
    }
    populate();
    apply();
  };
  $('options-cancel').onclick = close;
  $('preferences-export').onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify({version: 1, options: current}, null, 2)], {type: 'application/json'}));
    link.download = 'openbw-options.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  $('preferences-import').onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    try {
      if (file.size > 256 * 1024) throw new Error('File exceeds 256 KB.');
      const record = JSON.parse(await file.text());
      if (!dialog.open) return;
      if (record?.version !== 1 || !record.options?.hotkeys) throw new Error('Choose an exported OpenBW options file.');
      current = validateUIOptions(record.options);
      editor.cancelCapture();
      populate();
      apply();
      status.textContent = 'Previewing imported settings. Apply to keep them.';
    } catch (error) { status.textContent = `Import failed: ${error.message}`; }
  };
  for (const button of form.querySelectorAll('[data-preset]')) {
    button.onclick = () => {
      const presets = {
        minimal: { labels: 'icons', commandScale: '90', selectionScale: '100', wireHealth: 'off' },
        compact: { labels: 'both', commandScale: '100', selectionScale: '100', wireHealth: 'off' },
        expanded: { labels: 'both', commandScale: '115', selectionScale: '125', wireHealth: 'on' },
      };
      current = validateUIOptions({ ...current, hud: 'compact', ...presets[button.dataset.preset] });
      populate();
      apply();
    };
  }
  const dismiss = () => {
    if (JSON.stringify(current) === JSON.stringify(saved) || confirm('Discard changes to your options?')) close();
  };
  $('options-close').onclick = dismiss;
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  window.addEventListener('keydown', event => {
    if (!dialog.open || event.code !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!touchMenus.back()) dismiss();
  }, { capture: true });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const live = hooks.shortcuts?.() || { rows: [], visible: [] };
    if (shortcuts.shortcutConflicts(current.hotkeys, live.rows, live.visible).length) {
      status.textContent = 'Resolve the conflicting shortcuts before applying.';
      $('tab-hotkeys').click();
      editor.render();
      return;
    }
    try { saved = writeUIOptions(localStorage, current); }
    catch (error) {
      status.textContent = `Options could not be saved. ${error.message}`;
      console.error('Cannot save interface options:', error);
      return;
    }
    status.textContent = '';
    $('options-notice').hidden = true;
    close();
  });
  media.addEventListener('change', apply);
  addEventListener('resize', apply);
  populate();
  apply();
  return {
    get preferences() { return { ...current }; },
    get resolved() { return resolved(); },
    get open() { return dialog.open; },
    get minimapSize() { return resolved().classic ? classicHudMetrics(current, innerHeight).minimap : minimapSize(current, media.matches, innerWidth, innerHeight); },
    show(tab) { open(); if (tab) $(`tab-${tab}`).click(); },
    setMissionActive(active) { missionActive = active; apply(); },
    refreshHUD,
    subscribe(listener) { listeners.add(listener); },
    setGameHooks(value) { hooks = value; },
  };
}
