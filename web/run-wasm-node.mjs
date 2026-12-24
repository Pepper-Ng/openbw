// Headless verification of the browser wasm code path (web/openbw.wasm) under
// Node's WASI. Provides the env.js_read_data / js_file_size file bridge backed
// by the local MPQs + map, runs init + a few ticks, and dumps the rendered
// framebuffer to a PPM — proving wasm_backend.cpp renders correctly.
//
//   node web/run-wasm-node.mjs out.ppm
import { WASI } from 'node:wasi';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sealCampaignSave, validateCampaignSave, verifyCampaignReplay } from './campaign-saves.js';
import { campaignPackMissions, readPlainMissionPack, auditScenario, scenarioSections } from './prepare-campaign.mjs';
import { campaignVariants, resolveCampaignMission } from './campaign-variants.js';
import { activateCommand, commandShortcuts } from './hotkeys.js';
import { objectiveProgress } from './campaign-presentation.js';

if (process.argv[2] === '--test-gameplay-ui') {
  const goalEngine = {
    openbw_mission_goal: () => 1,
    openbw_mission_switch: () => false,
  };
  assert.deepEqual(objectiveProgress(goalEngine, 'terran01', 21, 2), [], 'Unexpected page shape stays read-only text');
  assert.deepEqual(objectiveProgress(goalEngine, 'terran03', 8, 1), [], 'Survival is not complete while the timer runs');
  assert.deepEqual(objectiveProgress(goalEngine, 'bwzerg05', 29, 3).slice(1), [null, null],
    'Missing heroes are not defeated before the mission creates them');
  goalEngine.openbw_mission_switch = index => index === 3;
  assert.deepEqual(objectiveProgress(goalEngine, 'bwzerg05', 29, 3).slice(1),
    [{count: 1, total: 1}, {count: 1, total: 1}]);
  assert.deepEqual(objectiveProgress(goalEngine, 'terran01', 9, 3)[2], null, 'The new Raynor survival line stays unmarked');
  const { compactCommandsEnabled, createCompactCommands, createObjectiveUpdates, validateDecks } = await import('./gameplay-ui.js');
  const compactOptions = { commands: 'contextual', layout: 'adaptive' };
  for (const cursor of [0, 3]) assert.equal(compactCommandsEnabled(compactOptions, true, cursor, '0\t0\t1'), true,
    'Hovering a unit must not change the command layout');
  for (const cursor of [1, 2, 4]) assert.equal(compactCommandsEnabled(compactOptions, true, cursor, '0\t0\t1'), false,
    'Targeting and construction retain their native command cards');
  assert.equal(compactCommandsEnabled(compactOptions, false, 0, '0\t0\t1'), false);
  assert.equal(compactCommandsEnabled({ ...compactOptions, commands: 'full' }, true, 0, '0\t0\t1'), false);
  assert.equal(compactCommandsEnabled({ ...compactOptions, layout: 'grid' }, true, 0, '0\t0\t1'), false);
  assert.equal(compactCommandsEnabled(compactOptions, true, 0, '0\t1\t1'), false);
  const row = (action, enabled = '1', extra = '') => ({ command: `${action}:${extra || '228:44:61:0'}`,
    fields: ['', action, enabled, '-1', '0', '0', '1', '', '', '0', `${action}:${extra || '228:44:61:0'}`] });
  const base = [row('move'), row('attack'), row('hold'), row('stop', '0'), row('patrol')];
  const plan = createCompactCommands();
  const worker = [...base, row('gather'), row('repair'), row('build-menu'), row('advanced-menu')];
  const first = plan(worker, 'scv');
  const layouts = validateDecks({'7': [row('repair').command, null, row('move').command]});
  const custom = plan(worker, '7\t0\t1', false, 'attack', layouts);
  assert.deepEqual(custom.primary.map(r => r?.command.split(':')[0] ?? null), ['repair', null, 'move', null]);
  assert.deepEqual([...custom.primary.filter(Boolean), ...custom.secondary].map(r => r.command).sort(),
    worker.map(r => r.command).sort(), 'Changing slots preserves access to every native action');
  assert.throws(() => validateDecks({'7': [row('repair').command, row('repair').command, null]}));
  assert.throws(() => validateDecks({'0': [row('repair').command, null, null]}));
  assert.equal(first.primary.length, 4, 'Workers use four fixed cells instead of a forced 3x3 card');
  assert.deepEqual(first.primary.map(row => row?.command.split(':')[0] ?? null), ['attack', 'build-menu', 'stop', null]);
  const moving = plan(worker.map(command => command.command.startsWith('stop:') ? row('stop') : command), 'scv');
  assert.deepEqual(first.primary.map(row => row?.command), moving.primary.map(row => row?.command), 'Idle Stop remains in its slot');
  assert.ok(first.secondary.some(row => row.command.startsWith('repair:')), 'Explicit Repair remains available under More');
  const caster = [...base, row('spell', '0', '228:19:61:0')];
  const spells = plan(caster, 'templar');
  assert.equal(spells.primary.length, 6);
  assert.equal(spells.primary[3].command, 'spell:228:19:61:0');
  const added = plan([...caster, row('spell', '1', '228:20:61:0')], 'templar');
  assert.equal(added.primary[3].command, spells.primary[3].command, 'New abilities fill empty cells without shifting existing spells');
  const removed = plan([...base, row('spell', '1', '228:20:61:0')], 'templar');
  assert.equal(removed.primary[3], null, 'A disappearing ability reserves its old cell');
  assert.equal(removed.primary[4].command, 'spell:228:20:61:0');
  const additional = plan([...caster, row('spell', '1', '228:20:61:0'), row('archon')], 'templar');
  assert.ok(additional.secondary.some(row => row.command.startsWith('archon:')), 'Less common abilities use More once primary slots are occupied');
  const pinned = plan([...caster, row('spell', '1', '228:20:61:0')], 'templar', true);
  assert.deepEqual(pinned.primary.map(row => row?.command.split(':')[0] ?? null), ['attack', 'move', 'hold', 'stop', 'spell', null]);
  assert.ok(pinned.secondary.some(row => row.command === 'spell:228:20:61:0'), 'An ability displaced by Move remains under More');
  assert.deepEqual(plan(worker, 'scv', true), first, 'Worker shortcuts do not change');
  for (const [before, after, context] of [['cloak', 'decloak', 'ghost'], ['burrow', 'unburrow', 'zerg'], ['siege', 'unsiege', 'tank']]) {
    const a = plan([...base, row(before)], context), b = plan([...base, row(after)], context);
    assert.equal(a.primary.findIndex(row => row?.command.startsWith(`${before}:`)),
      b.primary.findIndex(row => row?.command.startsWith(`${after}:`)), 'Toggle abilities share one slot');
  }
  for (const commands of [worker, caster, [...base, row('unload-all'), row('unload', '1', '0:44:61:1234')]]) {
    const result = plan(commands, 'coverage');
    assert.deepEqual([...result.primary.filter(Boolean), ...result.secondary].map(row => row.command).sort(),
      commands.map(row => row.command).sort(), 'Every native action remains accessible exactly once');
  }
  for (const commands of [[], [row('build')], [row('train')], [row('morph')], [row('back')], [row('confirm'), row('back')]])
    assert.equal(plan(commands, 'other'), null, 'Construction, production and targeting retain their original presentation');
  const { default: catalog } = await import('./hotkey-catalog.js');
  const unarmed = base.filter(command => !command.command.startsWith('attack:'));
  const observer = plan(unarmed, '84\t0\t2');
  assert.equal(observer.primary.length, 4, 'Scouts do not reserve unused caster slots');
  assert.ok(observer.primary[0].command.startsWith('move:'), 'Unarmed units expose Move instead of Attack');
  const medic = plan([...unarmed, row('heal')], '34\t0\t1');
  assert.ok(medic.primary[0].command.startsWith('heal:'), 'Medic healing is a primary action');
  const mixedMedic = plan([...base, row('heal')], '34\t0\t1');
  assert.ok(mixedMedic.primary[0].command.startsWith('attack:'), 'Mixed armed/Medic selections retain Attack');
  assert.ok(mixedMedic.primary[1].command.startsWith('heal:'), 'Mixed Medic selections also retain accessible healing');
  const ability = label => {
    const entry = catalog.find(entry => entry.label === label);
    assert.ok(entry, `Native ability ${label} exists`);
    return row(entry.id.split(':')[0], '1', entry.id.split(':').slice(1).join(':'));
  };
  const matrix = ability('Defensive Matrix'), irradiate = ability('Irradiate'), emp = ability('EMP Shockwave');
  const vesselBefore = plan([...unarmed, matrix, emp], '9\t0\t1');
  assert.equal(vesselBefore.primary[3].command, matrix.command);
  assert.equal(vesselBefore.primary[4], null, 'Vessels reserve the Irradiate slot even if EMP is researched first');
  assert.ok(vesselBefore.secondary.some(command => command.command === emp.command));
  const vesselAfter = plan([...unarmed, matrix, emp, irradiate], '9\t0\t1');
  assert.equal(vesselAfter.primary[4].command, irradiate.command);
  const lockdown = ability('Lockdown');
  const ghostBefore = plan([...base, lockdown], '1\t0\t1');
  assert.equal(ghostBefore.primary[3], null, 'Ghosts reserve Cloak rather than letting Nuclear Strike displace it');
  assert.equal(ghostBefore.primary[4].command, lockdown.command);
  const transport = plan([...unarmed, row('unload-all', '0')], '11\t0\t1');
  assert.ok(transport.primary[3].command.startsWith('unload-all:'));
  assert.equal(transport.primary[3].fields[2], '0', 'Empty transports keep a disabled Unload slot');
  const objectives = createObjectiveUpdates();
  assert.deepEqual(objectives.update(''), { changed: false, unread: false, announce: false });
  assert.deepEqual(objectives.update('Initial objectives'), { changed: false, unread: false, announce: false });
  assert.deepEqual(objectives.update('New objectives'), { changed: true, unread: true, announce: true });
  assert.deepEqual(objectives.update('New objectives'), { changed: false, unread: true, announce: false }, 'Repeated frames never repeat announcements');
  objectives.acknowledge();
  assert.equal(objectives.unread, false);
  assert.deepEqual(objectives.update('Another objective', { viewed: true }), { changed: true, unread: false, announce: false });
  objectives.update('Historical objectives', { recovering: true });
  assert.deepEqual(objectives.update('Restored objectives', { recovering: true }), { changed: true, unread: false, announce: false });
  assert.equal(objectives.update('Restored objectives').unread, false, 'Recovery history does not create stale unread badges');
  console.log('Stable worker/combat/caster slots, toggle families, complete More coverage and objective update/recovery state passed.');
  process.exit(0);
}

if (process.argv[2] === '--test-hotkeys') {
  const { default: catalog } = await import('./hotkey-catalog.js');
  const { generateHotkeyCatalog } = await import('./generate-hotkey-catalog.mjs');
  const { commandShortcuts, resolveShortcut, activeShortcuts, validateChord, validateHotkeys, shortcutConflicts,
    formatChord, commandHint } = await import('./hotkeys.js');
  assert.deepEqual(commandHint('Marine', 'KeyA', 'train:0:44:61:0'), { index: 1, badge: '' });
  assert.deepEqual(commandHint('Marine', 'KeyM', 'train:0:44:61:0'), { index: 0, badge: '' });
  assert.deepEqual(commandHint('Marine', 'KeyZ', 'train:0:44:61:0'), { index: -1, badge: 'Z' });
  assert.deepEqual(commandHint('Marine', 'Numpad7'), { index: -1, badge: '#7' });
  assert.deepEqual(commandHint('Marine', 'Ctrl+KeyA'), { index: -1, badge: 'Ctrl + A' },
    'Modifier chords must not masquerade as single-letter shortcuts');
  assert.deepEqual(commandHint('Cancel', 'Escape', 'cancel:228:44:61:32'), { index: -1, badge: '' });
  assert.deepEqual(commandHint('Cancel', 'F6', 'back:228:44:61:0'), { index: -1, badge: 'F6' });
  assert.deepEqual(commandHint('Cancel', 'KeyC', 'back:228:44:61:0'), { index: 0, badge: '' });
  assert.deepEqual(commandHint('Halt Construction', 'Escape', 'stop:228:44:61:0'), { index: -1, badge: '' });
  assert.deepEqual(commandHint('Move', 'Escape', 'move:228:44:61:0'), { index: -1, badge: 'Esc' });
  assert.deepEqual(commandHint('Marine', null), { index: -1, badge: '' });
  assert.equal(formatChord('Ctrl+Numpad7'), 'Ctrl + #7');
  const { readUIOptions, writeUIOptions, UI_OPTIONS_KEY } = await import('./ui-options.js');
  assert.deepEqual(catalog, generateHotkeyCatalog(), 'Committed hotkey catalog must match native definitions');
  assert.ok(catalog.length > 150);
  const marine = catalog.find(entry => entry.id === 'train:0:44:61:0');
  assert.equal(marine.key, 'm');
  assert.ok(marine.context.includes('Barracks'));
  const rows = commandShortcuts('Barracks\nm\tMarine\t1\t0\t50\t0\t1\t\t\t0\ttrain:0:44:61:0\ng\tGhost\t1\t1\t25\t75\t1\t\t\t0\ttrain:1:44:61:0');
  const key = (code, extra = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...extra });
  const settings = { profile: 'classic', bindings: { [marine.id]: 'KeyA' } };
  assert.equal(resolveShortcut(key('KeyA'), rows, settings)[0].command, marine.id);
  assert.equal(resolveShortcut(key('KeyM'), rows, settings).length, 0, 'Remapping disables the old shortcut');
  assert.equal(resolveShortcut(key('KeyA', { shiftKey: true }), rows, settings)[0].command, marine.id, 'Shift retains queued actions');
  assert.equal(resolveShortcut(key('KeyA', { key: 'ф' }), rows, settings)[0].command, marine.id, 'Physical positions work across keyboard layouts');
  for (const chord of ['F6', 'F24', 'Numpad7', 'NumpadParenLeft', 'Lang1', 'Semicolon', 'Alt+KeyA', 'Ctrl+Shift+KeyA']) {
    const [code] = chord.split('+').slice(-1);
    const custom = { bindings: { [marine.id]: chord } };
    const event = key(code, { ctrlKey: chord.includes('Ctrl+'), shiftKey: chord.includes('Shift+'), altKey: chord.includes('Alt+') });
    assert.equal(resolveShortcut(event, rows, custom)[0].command, marine.id);
  }
  assert.equal(resolveShortcut(key('KeyM'), rows, { bindings: { [marine.id]: null } }).length, 0);
  assert.ok(shortcutConflicts({ bindings: { [marine.id]: 'KeyG' } }).some(c => c.second.id === marine.id || c.first.id === marine.id));
  assert.equal(shortcutConflicts(settings).length, 0, 'Barracks A does not conflict with mobile Attack');
  assert.ok(shortcutConflicts({ bindings: { [marine.id]: 'Tab' } }).length, 'Global shortcuts conflict in every context');
  assert.equal(shortcutConflicts({ bindings: { [marine.id]: 'Tab', 'selection:next': 'F6' } }).length, 0);
  const mutalisk = catalog.find(entry => entry.label === 'Morph Zerg Mutalisk');
  assert.equal(shortcutConflicts({ bindings: { [marine.id]: 'KeyV', [mutalisk.id]: 'KeyV' } }).length, 0,
    'Different producers can reuse a key');
  const grid = activeShortcuts(rows, { profile: 'grid', bindings: { [marine.id]: 'KeyA' } });
  assert.equal(grid.find(entry => entry.id === marine.id).chord, 'KeyA');
  assert.equal(grid.find(entry => entry.id === rows[1].id).chord, 'KeyQ');
  assert.equal(activeShortcuts([rows[1]], { profile: 'grid', bindings: { [marine.id]: 'KeyQ' } }).find(entry => entry.id === rows[1].id).chord,
    'KeyQ', 'Overrides in other contexts do not consume grid keys');
  const conflicting = { bindings: { [marine.id]: 'KeyG' } };
  assert.equal(resolveShortcut(key('KeyG'), rows, conflicting).length, 2, 'Ambiguous keys are not silently resolved');
  for (const chord of ['Ctrl+KeyR', 'Meta+KeyW', 'ControlLeft', 'Unidentified', 'Ctrl+Ctrl+KeyA', 'KeyA+Shift'])
    assert.throws(() => validateChord(chord));
  for (const value of [null, [], { profile: 'unknown' }, { bindings: null }, { bindings: { ['__proto__']: 'KeyA' } },
    { bindings: { 'unknown:0:44:61:0': 'KeyA' } }])
    assert.throws(() => validateHotkeys(value));
  const records = new Map(), storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  records.set('openbw-alt-esc', 'CapsLock');
  assert.equal(readUIOptions(storage).hotkeys.bindings['global:alternate-cancel'], 'CapsLock');
  writeUIOptions(storage, { hotkeys: settings });
  assert.deepEqual(readUIOptions(storage).hotkeys, settings);
  const saved = records.get(UI_OPTIONS_KEY);
  const draft = readUIOptions(storage); draft.hotkeys.bindings[marine.id] = 'KeyZ';
  assert.equal(records.get(UI_OPTIONS_KEY), saved, 'Editing a draft does not mutate saved bindings');
  console.log(`Hotkey catalog (${catalog.length} commands), context conflicts, remapping, unbinding, grid, chords and persistence passed.`);
  process.exit(0);
}

if (process.argv[2] === '--test-interface') {
  const { DEFAULT_UI_OPTIONS, UI_OPTIONS_KEY, validateUIOptions, resolveUIOptions,
    readUIOptions, writeUIOptions, actionButtonSize, resourceFontSize, minimapSize } = await import('./ui-options.js');
  const records = new Map();
  const { classicHudActive, classicHudMetrics, classicHudLayout, classicCommandPage, classicFrameShape,
    classicEdgeScrollDirection } = await import('./classic-hud.js');
  assert.equal(classicHudActive({ hud: 'classic' }, false, 1440, 900), true);
  for (const [coarse, width, height] of [[true, 1440, 900], [false, 959, 900], [false, 1440, 639]])
    assert.equal(classicHudActive({ hud: 'classic' }, coarse, width, height), false, 'Classic must not displace mobile or undersized layouts');
  assert.equal(classicHudActive({ hud: 'compact' }, false, 1440, 900), false);
  const { touchConsoleLayout } = await import('./classic-touch.js');
  const { browserGutters, touchBounds } = await import('./ui-runtime.js');
  assert.deepEqual(touchBounds(729, 729, 729, 0), {left: 0, right: 0, menuRight: 0});
  assert.deepEqual(touchBounds(776, 729, 776, 0), {left: 0, right: 0, menuRight: 47});
  assert.deepEqual(touchBounds(776, 729, 776, 47), {left: 0, right: 0, menuRight: 47});
  assert.deepEqual(touchBounds(776, 729, 720, 10), {left: 10, right: 46, menuRight: 47});
  assert.deepEqual(touchBounds(729, 729, 776, 0), {left: 0, right: 0, menuRight: 0});
  assert.deepEqual(touchBounds(844, 844, 750, 30), {left: 30, right: 64, menuRight: 64});
  assert.deepEqual(touchBounds(844, 844, 843.984375, 47), {left: 0, right: 0, menuRight: 0});
  assert.deepEqual(browserGutters(844, 729, 47, 0, 90), [0, 0]);
  assert.deepEqual(browserGutters(844, 729, 0, 47, 270), [0, 0]);
  assert.deepEqual(browserGutters(844, 776, 47, 0, 90), [0, 0]);
  assert.deepEqual(browserGutters(844, 844, 47, 47, 270), [0, 0]);
  assert.deepEqual(browserGutters(844, 797, 47, 47, 270), [0, 47]);
  assert.deepEqual(browserGutters(844, 797, 47, 47, -90), [0, 47]);
  assert.deepEqual(browserGutters(844, 797, 47, 47, 90), [47, 0]);
  assert.deepEqual(browserGutters(844, 750, 47, 47, 90), [47, 47]);
  assert.deepEqual(browserGutters(844, 720, 47, 47, 90), [0, 0]);
  assert.deepEqual(browserGutters(844, 797, 47, 47, 0), [0, 0]);
  assert.deepEqual(browserGutters(844, 797, 47, 0, 0), [47, 0]);
  assert.deepEqual(browserGutters(844, 797, 0, 47, 0), [0, 47]);
  const touchPrefs = { touchHud: 'classic', consoleHeight: 'balanced' };
  for (const [coarse, width, height, expected] of [[true, 568, 320, true], [true, 1024, 768, true],
    [true, 390, 844, false], [true, 640, 640, false], [false, 1440, 900, false]]) {
    const resolved = resolveUIOptions(touchPrefs, coarse, width, height);
    assert.equal(resolved.classicTouch, expected);
    assert.equal(resolved.classic, false, 'Touch preference never activates desktop Classic');
    assert.equal(resolveUIOptions({}, coarse, width, height).classicTouch, false);
    assert.equal(resolveUIOptions({hud: 'classic'}, coarse, width, height).classicTouch, false);
    if (!expected) continue;
    assert.deepEqual([resolved.layout, resolved.commands, resolved.buildings, resolved.unavailable, resolved.consoleButtons],
      ['grid', 'full', 'split', 'show', 'icons']);
    for (const mirrored of [false, true]) {
      const layout = touchConsoleLayout(width, height, {...resolved, mirrored}, 84, 180, 130);
      assert.ok(layout.cell >= 44 && layout.height <= height - 130);
      assert.equal(layout.commands.height, 3 * layout.cell + 8);
      const panels = [layout.minimap, layout.info, layout.portrait, layout.commands];
      if (mirrored) panels.reverse();
      for (const [index, panel] of panels.entries()) {
        assert.ok(panel.x >= 0 && panel.x + panel.width <= width);
        if (index) assert.ok(panels[index - 1].x + panels[index - 1].width <= panel.x);
      }
      const fullTouch = resolveUIOptions({...touchPrefs, touchConsole: 'adaptive', commands: 'contextual',
        buildings: 'strip', unavailable: 'hide'}, true, 640, 360);
      assert.deepEqual([fullTouch.commands, fullTouch.buildings, fullTouch.unavailable], ['full', 'split', 'hide'],
        'Older touch profiles get the full card without changing the explicit locked-button preference');
      assert.equal(touchConsoleLayout(568, 290, fullTouch, 50, 96, 130).rows, 3);
      assert.equal(touchConsoleLayout(568, 289, fullTouch, 50, 96, 130).rows, 2);
    }
  }
  const upright = resolveUIOptions(touchPrefs, true, 320, 568);
  assert.deepEqual([upright.layout, upright.commands, upright.buildings], ['adaptive', 'contextual', 'strip']);
  for (const mirrored of [false, true]) {
    const prefs = {...resolveUIOptions(touchPrefs, true, 844, 390), mirrored};
    const normal = touchConsoleLayout(750, 390, prefs, 55, 109, 120, {bottom: 21, count: 1});
    for (const [left, right, angle] of [[47, 47, 90], [47, 47, 270], [47, 47, -90], [47, 47, 0], [47, 0, 90], [0, 47, 90]]) {
      const width = 750 + left + right;
      const commandGuard = mirrored ? (angle === 270 || angle === -90 ? 0 : left) : (left && angle === 90 ? 0 : right);
      const insets = {left, right, bottom: 21, angle};
      for (let count = 1; count <= 12; ++count) {
        const layout = touchConsoleLayout(width, 390, prefs, 55, 109, 120, {...insets, count});
        const commandEdge = mirrored ? layout.commands.x : width - layout.commands.x - layout.commands.width;
        assert.equal(commandEdge, commandGuard + 7);
        for (const slot of ['minimap', 'commands', 'portrait']) {
          assert.equal(layout[slot].width, normal[slot].width);
          assert.equal(layout[slot].height, normal[slot].height);
        }
        assert.ok(layout.info.width >= normal.info.width);
        assert.equal(layout.baseBridge, normal.baseBridge, 'Selection size does not resize the battlefield');
        assert.equal(layout.columns, Math.min(count, 6));
        assert.ok(layout.tile >= 44 && layout.info.bottom >= 21);
        assert.ok(layout.columns * layout.tile + layout.summary <= layout.info.width);
        assert.ok(Math.ceil(count / layout.columns) * layout.tileHeight <= layout.info.height);
        const low = touchConsoleLayout(width, 390, {...prefs, consoleHeight: 'low'}, 55, 109, 120, {...insets, count});
        assert.equal(low.bridge, 97, 'Low retains the original center height for every selection');
        assert.equal(low.info.height, 64);
        assert.equal(low.tileHeight, count > 6 ? 32 : 44);
        assert.equal(low.columns, Math.min(count, 6));
        assert.ok(Math.ceil(count / low.columns) * low.tileHeight <= low.info.height);
        if (left && right && !commandGuard) assert.equal(low.info.width, 434);
      }
    }
    const notch = {left: 47, right: 47, bottom: 21, angle: mirrored ? 270 : 90};
    for (const height of [320, 390]) {
      const layoutAt = (minimap, gameInset = prefs.gameInset, insets = notch) => {
        const options = {...prefs, minimap, gameInset};
        return touchConsoleLayout(844, height, options, 55, minimapSize(options, true, 844, height), 120, insets);
      };
      const standard = layoutAt(100);
      for (const scale of [50, 100, 101, 110, 150, 200]) {
        const layout = layoutAt(scale);
        const mapEdge = mirrored ? 844 - layout.minimap.x - layout.map : layout.minimap.x;
        assert.equal(mapEdge, 19, 'Map scale does not displace the outside edge');
        assert.equal(layout.minimap.width, layout.minimap.height);
        assert.equal(layout.info.width + layout.map, standard.info.width + standard.map,
          'The center bar absorbs only the change in map size');
        assert.deepEqual(layout.commands, standard.commands);
        const guarded = layoutAt(scale, 'on');
        assert.equal(guarded.mapInset, 47);
        assert.equal(guarded.map, layout.map);
        assert.equal(guarded.info.width, layout.info.width - 34);
        assert.equal(mirrored ? 844 - guarded.minimap.x - guarded.map : guarded.minimap.x, 53);
        assert.deepEqual(layoutAt(scale, 'on', {}), layoutAt(scale, 'off', {}));
        assert.equal(layoutAt(scale, 'on', {...notch, angle: mirrored ? 90 : 270}).mapInset, 0);
      }
      assert.ok(layoutAt(200).map > standard.map, 'The enlarged map still grows');
      for (const covered of [0, 12, 47]) {
        const commandSide = {...notch, angle: mirrored ? 90 : 270,
          coveredLeft: mirrored ? covered : 0, coveredRight: mirrored ? 0 : covered};
        for (const inset of ['on', 'off']) {
          const layout = layoutAt(100, inset, commandSide);
          assert.equal(layout.commandGuard + covered, 47, 'Reserve the command-side cutout exactly once');
          assert.equal(layout.mapInset, 0, 'A clipped command edge does not change the physical notch side');
        }
      }
    }
    const flat = touchConsoleLayout(568, 320, {...prefs, consoleHeight: 'low'}, 48, 96, 120, {count: 12});
    assert.equal(flat.bridge, 81, 'Low retains its original height without a home indicator');
    assert.equal(flat.info.height, 64);
  }
  const edgeCases = [[720, 0, 1], [1439, 0, 2], [1439, 450, 3], [1439, 899, 4],
    [720, 899, 5], [0, 899, 6], [0, 450, 7], [0, 0, 8], [720, 450, 0],
    [720, 798, 0], [720, 893, 0], [720, 894, 5], [720, 5, 1], [720, 6, 0],
    [-1, 450, 0], [1440, 450, 0], [720, -1, 0], [720, 900, 0]];
  for (const [x, y, direction] of edgeCases)
    assert.equal(classicEdgeScrollDirection(x, y, 1440, 900), direction, `Window edge direction at ${x},${y}`);
  const classic = resolveUIOptions({ hud: 'classic', layout: 'adaptive', buildings: 'strip', commands: 'contextual' }, false, 1440, 900);
  assert.deepEqual([classic.classic, classic.layout, classic.buildings, classic.commands], [true, 'grid', 'split', 'full']);
  const restored = resolveUIOptions({ hud: 'classic', layout: 'adaptive', buildings: 'strip', commands: 'contextual' }, true, 390, 844);
  assert.deepEqual([restored.classic, restored.layout, restored.buildings, restored.commands], [false, 'adaptive', 'strip', 'contextual']);
  for (const scale of [75, 100, 150]) for (const height of [640, 900]) {
    const metrics = classicHudMetrics({ scale, minimap: 200 }, height);
    assert.ok(metrics.height <= height * .3 && metrics.height >= 120);
    assert.ok(metrics.minimap <= metrics.height - 16);
    assert.equal(metrics.reserved + metrics.overlap, metrics.height);
    assert.equal(metrics.overlap, Math.round(61 * metrics.scale));
    assert.ok(metrics.reserved < metrics.height, 'The battlefield extends beneath the taller console wings');
    assert.equal(classicEdgeScrollDirection(480, height - metrics.reserved - 1, 960, height), 0,
      'The terrain boundary must never activate downward scrolling');
    assert.equal(classicEdgeScrollDirection(480, height - 1, 960, height), 5,
      'Downward scrolling starts at the outer window edge at every UI scale');
    for (const width of [960, 1440, 1920]) {
      const layout = classicHudLayout(width, metrics);
      for (const slot of ['map', 'menu', 'info', 'portrait', 'commands']) {
        const rect = layout[slot];
        assert.ok(rect.x >= 0 && rect.x + rect.width <= width + .001, `${slot} fits the console width`);
        assert.ok(rect.y >= 0 && rect.y + rect.height <= metrics.height + .001, `${slot} fits the console height`);
      }
      assert.equal(layout.slices[1][2], 1, 'Only a one-pixel center strip widens');
      assert.ok(layout.slices.every(slice => slice[6] > 0), 'Every artwork slice has a positive destination width');
      assert.ok(Math.abs(layout.slices.reduce((sum, slice) => sum + slice[6], 0) - width) < .001);
      assert.equal(layout.portrait.width, 60 * metrics.scale);
      assert.equal(layout.portrait.height, 56 * metrics.scale);
    }
  }
  const original = classicHudLayout(640, classicHudMetrics({ scale: 100, minimap: 100 }, 900));
  assert.deepEqual(original.map, { x: 6, y: 33, width: 128, height: 128 });
  assert.deepEqual(original.info, { x: 160, y: 73, width: 240, height: 88 });
  assert.deepEqual(original.portrait, { x: 413, y: 95, width: 60, height: 56 });
  assert.deepEqual(original.commands, { x: 505, y: 44, width: 130, height: 116 });
  const frame = new Uint8ClampedArray(640 * 480 * 4).fill(64);
  for (let i = 3; i < frame.length; i += 4) frame[i] = 255;
  const black = (x, y) => frame.fill(0, (y * 640 + x) * 4, (y * 640 + x) * 4 + 3);
  for (let y = 315; y < 372; y++) for (let x = 160; x < 400; x++) black(x, y);
  black(200, 400);
  const shape = classicFrameShape(frame, 640, 480);
  assert.equal(shape.opening, 57);
  assert.equal(frame[(340 * 640 + 200) * 4 + 3], 0, 'The upper connected opening is transparent');
  assert.equal(frame[(400 * 640 + 200) * 4 + 3], 255, 'Enclosed black panel details stay opaque');
  assert.equal(frame[(340 * 640 + 80) * 4 + 3], 255, 'The taller wings stay opaque');
  assert.equal(frame[(372 * 640 + 200) * 4 + 3], 255, 'The lower center panel stays opaque');
  assert.equal(classicHudMetrics({ scale: 100, minimap: 100 }, 900, shape.opening).reserved, 108);
  assert.throws(() => classicFrameShape(frame, 320, 480), /Unsupported classic console image/);
  const shadowFrame = frame.slice();
  for (let y = 372; y < 379; y++) shadowFrame.set([0, 0, 24, 255], (y * 640 + 200) * 4);
  shadowFrame.set([24, 24, 24, 255], (315 * 640 + 80) * 4);
  shadowFrame.set([0, 0, 24, 255], (400 * 640 + 200) * 4);
  assert.equal(classicFrameShape(shadowFrame, 640, 480).opening, 64);
  for (let y = 372; y < 379; y++)
    assert.equal(shadowFrame[(y * 640 + 200) * 4 + 3], 0, 'Near-black exterior shadows must reveal terrain');
  assert.equal(shadowFrame[(379 * 640 + 200) * 4 + 3], 255, 'The visible frame edge stays opaque');
  assert.equal(shadowFrame[(315 * 640 + 80) * 4 + 3], 255, 'Dark frame surfaces without an opening stay opaque');
  assert.equal(shadowFrame[(400 * 640 + 200) * 4 + 3], 255, 'Enclosed navy panel details stay opaque');
  const darkColumn = frame.slice();
  for (let y = 372; y < 480; y++) darkColumn.set([0, 0, 24, 255], (y * 640 + 200) * 4);
  assert.equal(classicFrameShape(darkColumn, 640, 480).opening, 73);
  assert.equal(darkColumn[(388 * 640 + 200) * 4 + 3], 255, 'Shadow trimming stops above the unit panel');
  const command = n => `a\tCommand ${n}\t1\t${n}\t0\t0\t1\t\t\t0\tcommand:${n}`;
  const cancel = '\x1b\tCancel\t1\t236\t0\t0\t1\t\t\t0\tcancel:228:44:61:32';
  const commands = Array.from({ length: 19 }, (_, n) => command(n));
  const seen = new Set();
  for (let page = 0; page < 4; page++) {
    const result = classicCommandPage([...commands, cancel], page);
    assert.equal(result.rows.length, 9);
    assert.equal(result.rows.at(-1), cancel, 'Cancel remains visible on every page');
    for (const row of result.rows) if (commands.includes(row)) seen.add(row);
  }
  assert.equal(seen.size, commands.length, 'Paging must retain every action');
  assert.equal(classicCommandPage(commands.slice(0, 9), 3).pages, 1);
  const shortPages = [0, 1, 2].map(page => classicCommandPage([...commands.slice(0, 8), cancel], page, 6));
  assert.ok(shortPages.every(page => page.rows.length === 6 && page.rows.at(-1) === cancel));
  assert.deepEqual(shortPages.flatMap(page => page.rows.filter(row => commands.includes(row))), commands.slice(0, 8));
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  assert.deepEqual(readUIOptions(storage), DEFAULT_UI_OPTIONS);
  for (const key of ['volume', 'effects', 'narration']) {
    assert.equal(validateUIOptions({ [key]: 0 })[key], 0);
    assert.throws(() => validateUIOptions({ [key]: 101 }));
    assert.throws(() => validateUIOptions({ [key]: -1 }));
  }
  assert.throws(() => validateUIOptions({ fullscreen: 'always' }));
  assert.throws(() => validateUIOptions({ minimapInset: 'invalid' }));
  assert.throws(() => validateUIOptions({ gameInset: 'invalid' }));
  assert.throws(() => validateUIOptions({ menuInset: 'invalid' }));
  assert.equal(validateUIOptions({}).menuInset, 'on');
  assert.equal(validateUIOptions({}).gameInset, 'off');
  assert.equal(validateUIOptions({minimapInset: 'on'}).gameInset, 'on');
  assert.equal(validateUIOptions({minimapInset: 'on', gameInset: 'off'}).gameInset, 'off');
  writeUIOptions(storage, {menuInset: 'off', gameInset: 'on'});
  assert.equal(readUIOptions(storage).menuInset, 'off');
  assert.equal(readUIOptions(storage).gameInset, 'on');
  assert.equal(validateUIOptions({}).holdMs, 350);
  for (let holdMs = 150; holdMs <= 500; holdMs += 50) assert.equal(validateUIOptions({holdMs}).holdMs, holdMs);
  for (const holdMs of [100, 175, 550, '350', null]) assert.throws(() => validateUIOptions({holdMs}));
  assert.throws(() => validateUIOptions({ appearance: 'unknown' }));
  assert.equal(resolveUIOptions({}, true).commands, 'contextual');
  assert.equal(resolveUIOptions({}, false).commands, 'full');
  assert.equal(resolveUIOptions({}, true).pause, 'pinned', 'Pause stays visible by default; sound stays in the menu');
  assert.equal(resolveUIOptions({}, true).sound, 'menu');
  assert.equal(readUIOptions(storage).placement, 'camera', 'Touch placement defaults to panning the map');
  writeUIOptions(storage, { placement: 'outline' });
  assert.equal(readUIOptions(storage).placement, 'outline', 'Outline dragging remains a saved preference');
  writeUIOptions(storage, { placement: 'camera' });
  assert.equal(readUIOptions(storage).placement, 'camera', 'Camera placement mode persists');
  assert.throws(() => validateUIOptions({ placement: 'unknown' }));
  records.clear();
  records.set(UI_OPTIONS_KEY, JSON.stringify({ version: 1, options: { scale: 125 } }));
  assert.equal(readUIOptions(storage).sound, 'menu', 'Older preferences receive the sound placement default');
  assert.equal(readUIOptions(storage).minimap, 100, 'Older preferences receive independent minimap sizing');
  assert.equal(readUIOptions(storage).groundTap, 'move', 'Older preferences keep ordinary ground movement');
  assert.equal(resolveUIOptions({ commands: 'full', input: 'touch' }, true).commands, 'full');
  assert.equal(resolveUIOptions({ commands: 'contextual', input: 'mouse' }, false).commands, 'contextual');
  assert.equal(resolveUIOptions({ buildings: 'split', input: 'touch' }, true).buildings, 'split');
  assert.equal(resolveUIOptions({ buildings: 'strip', input: 'mouse' }, false).buildings, 'strip');
  const custom = validateUIOptions({ input: 'mouse', commands: 'full', buildings: 'split', scale: 137,
    objectives: 'menu', pause: 'pinned', sound: 'pinned', minimap: 175, unavailable: 'show', layout: 'grid', groundTap: 'attack-move' });
  writeUIOptions(storage, custom);
  assert.deepEqual(readUIOptions(storage), custom);
  assert.equal(resolveUIOptions(custom, true).groundTap, 'attack-move', 'The army tap choice is independent of card layout');
  assert.throws(() => validateUIOptions({ groundTap: 'attack' }));
  for (const invalid of [null, [], { input: 'unknown' }, { scale: 74 }, { scale: 151 }, { scale: 100.5 },
    { scale: '100' }, { minimap: 49 }, { minimap: 201 }, { minimap: 100.5 }, { sound: 'unknown' }])
    assert.throws(() => validateUIOptions(invalid));
  records.set(UI_OPTIONS_KEY, '{bad');
  assert.throws(() => readUIOptions(storage));
  records.set(UI_OPTIONS_KEY, JSON.stringify({ version: 2, options: {} }));
  assert.throws(() => readUIOptions(storage), /version/);
  assert.throws(() => writeUIOptions({ setItem() { throw new Error('Storage blocked'); } }, custom), /Storage blocked/);
  for (const width of [320, 375, 390, 844, 1440]) {
    for (const scale of [75, 100, 150]) {
      const options = resolveUIOptions({ scale, layout: 'grid' }, true);
      const size = actionButtonSize(options, true, width);
      assert.ok(size >= 44, 'Touch targets must remain at least 44 CSS pixels');
      assert.ok(size * 3 + 48 <= width, 'Three columns must fit at every supported width and scale');
      const font = resourceFontSize(options, width);
      assert.ok(font >= 12 && font <= 20, 'Resources must stay readable without growing excessively');
      assert.equal(minimapSize(options, true, width, 844), minimapSize({ ...options, scale: 100 }, true, width, 844),
        'Minimap size must be independent from UI scale');
    }
    assert.ok(resourceFontSize({ scale: 100 }, width) > resourceFontSize({ scale: 75 }, width));
    for (const height of [390, 844]) for (const coarse of [false, true]) {
      const small = minimapSize({ minimap: 50 }, coarse, width, height);
      const normal = minimapSize({ minimap: 100 }, coarse, width, height);
      const large = minimapSize({ minimap: 200 }, coarse, width, height);
      assert.ok(small >= 48 && small < normal && normal < large);
      assert.ok(large <= Math.round(Math.min(width, height) * .45));
    }
  }
  const source = readFileSync('web/openbw.js', 'utf8');
  const start = source.indexOf('function wireInput(canvas, x) {');
  const end = source.indexOf('  const xy = (e)', start);
  assert.ok(start >= 0 && end > start);
  const setup = source.slice(start + 'function wireInput(canvas, x) {'.length, end);
  for (const input of ['auto', 'touch', 'mouse']) {
    const callbacks = new Map(), modes = [];
    const window = {
      matchMedia: query => ({ matches: query === '(pointer: coarse)', addEventListener() {} }),
      addEventListener: (event, callback) => callbacks.set(event, callback),
    };
    const preferences = { input, commands: 'contextual' };
    new Function('window', 'x', 'interfaceOptions', 'wireInput', setup)(window,
      { openbw_set_touch_controls: value => modes.push(value), openbw_set_edge_scroll_direction() {} }, { preferences }, {});
    callbacks.get('pointermove')({ pointerType: 'mouse' });
    callbacks.get('pointerdown')({ pointerType: 'touch' });
    assert.deepEqual(modes, input === 'auto' ? [1, 0, 1] : input === 'touch' ? [1] : [0]);
    assert.equal(preferences.commands, 'contextual', 'Device switching cannot change menu complexity');
  }
  console.log('Interface validation, persistence, input overrides, resource sizing and independent minimap/touch-target limits passed.');
  process.exit(0);
}

if (process.argv[2] === '--test-network') {
  const { PeerMesh, Lockstep, PeerDepartures } = await import('./net.js');
  const controls = [], turns = [], closed = [];
  const mesh = new PeerMesh({ localSlot: 0, onControl: (message, slot) => controls.push([message, slot]), onClose: slot => closed.push(slot) });
  const fake = () => ({ sent: [], setTurnHandler(handler) { this.turn = handler; }, sendTurn(...args) { this.sent.push(['turn', ...args]); }, sendControl(message) { this.sent.push(['control', message]); }, close() { this.onClose('closed'); } });
  const first = fake(), second = fake();
  mesh.add(1, first); mesh.add(2, second);
  first.onOpen();
  assert.equal(mesh.ready([0, 1, 2]), false, 'A partial mesh cannot start');
  second.onOpen();
  assert.equal(mesh.ready([0, 1, 2]), true);
  first.onControl({ t: 'ready' }); second.onControl({ t: 'ready' });
  assert.deepEqual(controls.map(entry => entry[1]), [1, 2], 'Sender identity comes from its direct connection');
  first.turn(0, new Uint8Array([1])); second.turn(0, new Uint8Array([2]));
  mesh.setTurnHandler((frame, bytes, slot) => turns.push([frame, bytes[0], slot]));
  assert.deepEqual(turns, [[0, 1, 1], [0, 2, 2]], 'Buffered turns retain each sender');
  mesh.sendTurn(1, new Uint8Array()); mesh.sendControl({ t: 'start' }, 2);
  assert.equal(first.sent.length, 1); assert.equal(second.sent.length, 2);
  mesh.remove(1); first.onControl({ t: 'stale' });
  assert.equal(controls.length, 2, 'Removed peers cannot inject stale controls');
  assert.equal(closed.length, 0, 'Intentional removal does not report an unrelated disconnect');
  const queue = new Lockstep({ x: {}, memory: {}, slots: [0, 1, 2], localSlot: 0 });
  assert.equal(queue.receiveTurn(7, 0, new Uint8Array()).ok, false);
  assert.equal(queue.receiveTurn(0, 0, new Uint8Array()).ok, false);
  mesh.close();
  const makeReplica = (localSlot, peers, slots = [0, 1, 2]) => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    const state = { frame: 0, applied: [] };
    const x = { openbw_out_len: () => 0, openbw_out_clear() {}, openbw_in_ptr: () => 0,
      openbw_apply: (owner, length) => state.applied.push([state.frame, owner, [...new Uint8Array(memory.buffer, 0, length)]]),
      openbw_step: () => state.frame++ };
    const lockstep = new Lockstep({ x, memory, slots, localSlot, delay: 2,
      send: message => { for (const replica of peers) if (replica.localSlot !== localSlot) replica.lockstep.receiveTurn(localSlot, message.f, message.d); } });
    return { localSlot, state, lockstep };
  };
  const replicas = [];
  for (const localSlot of [0, 1]) replicas.push(makeReplica(localSlot, replicas));
  replicas[0].lockstep.receiveTurn(2, 0, new Uint8Array([9]));
  const recovered = replicas[0].lockstep.departureSnapshot([2]).turns;
  for (const replica of replicas) replica.lockstep.scheduleDeparture(2, [2], recovered);
  for (let round = 0; round < 8; round++) for (const replica of replicas) replica.lockstep.tick();
  assert.deepEqual(replicas[0].state.applied, replicas[1].state.applied, 'Survivors recover the same final commands before a shared departure');
  assert.deepEqual(replicas[0].state.applied, [[0, 2, [9]], [2, 2, [2, 0, 87, 1]]], 'Disconnect uses the existing framed surrender command exactly once');
  assert.ok(replicas.every(replica => replica.state.frame > 2 && !replica.lockstep.slots.includes(2)), 'Survivors stop waiting only at the agreed turn');
  const blocked = makeReplica(0, []);
  blocked.lockstep.scheduleDeparture(0, [2], []);
  assert.equal(blocked.lockstep.tick(), false);
  assert.deepEqual(blocked.state.applied, [], 'Waiting for surviving input does not mutate native state partway through a turn');
  for (const lost of [[2], [0], [1, 3]]) {
    const slots = lost.length > 1 ? [0, 1, 2, 3] : [0, 1, 2];
    const survivors = slots.filter(slot => !lost.includes(slot)), peers = [], wire = [], failures = [];
    for (const localSlot of survivors) peers.push(makeReplica(localSlot, peers, slots));
    for (const replica of peers) replica.departures = new PeerDepartures({
      lockstep: replica.lockstep, player: replica.localSlot, playerSlots: Object.fromEntries(slots.map(slot => [slot, slot])), detach: () => {},
      send: (message, target = null) => { for (const peer of peers) if (peer !== replica && (target === null || peer.localSlot === target)) wire.push([peer, message, replica.localSlot]); },
      onError: error => failures.push(error.message),
    });
    peers[0].lockstep.receiveTurn(lost[0], 0, new Uint8Array([9]));
    for (const slot of lost) peers[0].departures.lost(slot);
    let remaining = 1000;
    while (wire.length && remaining-- > 0) {
      const [peer, message, sender] = wire.shift(); peer.departures.handle(message, sender);
    }
    assert.ok(remaining > 0, 'Departure agreement terminates');
    assert.deepEqual(failures, []);
    assert.ok(peers.every(peer => !peer.lockstep.networkPaused && lost.every(slot => !peer.departures.has(slot))), 'Every survivor accepts the same departed players');
    for (let round = 0; round < 8; round++) for (const peer of peers) peer.lockstep.tick();
    assert.deepEqual(peers[0].state.applied, peers[1].state.applied, 'Coordinated departures preserve all final commands');
    assert.ok(peers.every(peer => peer.lockstep.frame > 2 && lost.every(slot => !peer.lockstep.slots.includes(slot))), 'The surviving game continues');
    assert.equal(peers[0].departures.coordinator(), Math.min(...survivors), 'Authority moves to the lowest surviving player');
    for (const peer of peers) peer.departures.close();
  }
  const lastPlayer = makeReplica(1, [], [0, 1]);
  const lastRecovery = new PeerDepartures({ lockstep: lastPlayer.lockstep, player: 1, playerSlots: { 0: 0, 1: 1 }, send() {}, detach() {}, onError: error => assert.fail(error.message) });
  lastRecovery.lost(0);
  for (let tick = 0; tick < 6; tick++) lastPlayer.lockstep.tick();
  assert.deepEqual(lastPlayer.lockstep.slots, [1], 'The final survivor continues without waiting for the host');
  assert.deepEqual(lastPlayer.state.applied, [[1, 0, [2, 0, 87, 1]]]);
  lastRecovery.close();
  console.log('Mesh ownership, buffered input recovery, shared departure turns, host migration and simultaneous departure checks passed.');
  process.exit(0);
}

if (process.argv[2] === '--test-lobby') {
  const source = readFileSync('web/openbw.js', 'utf8');
  const extract = name => source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))?.[0];
  const functions = ['mpPlayers', 'mpMeshReady', 'mpAllLoaded', 'mpCanStart', 'mpLoadState', 'mpUpdateLobby', 'mpCancelCountdown', 'mpCountdown', 'mpOnControl'].map(extract);
  assert.ok(functions.every(Boolean), 'Actual ready/countdown lobby functions exist');
  const make = new Function('assert', `${functions.join('\n')}
    let mpRole = 'host', mpConnected = true, mpLocked = false, mpCountingDown = false, mpCountdownTimer = 0;
    let mpPlayer = 0, mpCapacity = 4, mpRosterVersion = 1, mpStarted = false, mpAdmissionLocked = false, mpSealing = false;
    const mpRoom = null, mpCode = '12345678', mpServerVersion = 1;
    const mpReadyFlags = Array(8).fill(false), mpRaceRevisions = Array(8).fill(0), sent = [], started = [];
    const mpMembers = Array.from({ length: 8 }, (_, player) => player < 3 ? { id: 'player-' + player, connected: true, peers: [0, 1, 2].filter(peer => peer !== player) } : null);
    const hashes = { mapHash: 'a'.repeat(14), engineHash: 'b'.repeat(64), assetHashes: Array(3).fill('c'.repeat(14)) };
    const mpPrepared = { ...hashes };
    const mpLoadStates = Array.from({ length: 8 }, (_, player) => ({ ready: player < 3, phase: 'Loaded', percent: 100, stagePercent: 100, ...hashes }));
    const field = () => ({ value: '1', dataset: {}, disabled: false, checked: false, textContent: '', classList: { toggle() {} } });
    const fields = () => Array.from({ length: 8 }, field);
    const mp = { r: fields(), s: fields(), n: fields(), readyStates: fields(), loadLabels: fields(), loadBars: fields(), loadRetry: field(), ready: field(), start: field(), cancel: field(), giSpeed: field(), giPlayers: field(), expires: field() };
    const mpLink = { ready: () => true, sendControl: message => sent.push(message) };
    const mpMine = () => mpPlayer;
    const mpPublishLobby = () => mpUpdateLobby();
    const failedPeers = [], mpPeerFailure = (...args) => failedPeers.push(args);
    const RACES = [-1, 0, 1, 2].map(value => ({ v: value })), MAPS = [{ file: 'map', starts: 4 }];
    const mpMap = 'map', COUNTDOWN = 5, LOCK_AT = 2;
    const resolveRace = race => race < 0 ? 1 : race, pickStartSlots = () => [0, 1, 2];
    const mpBoot = (...args) => started.push(args), mpSay = () => {};
    const setTimeout = () => 1, clearTimeout = () => {};
    mpCountdown(5);
    assert.equal(sent.length, 0, 'Host cannot count down without everyone ready');
    mpOnControl({ t: 'mesh-failed', peer: 3, member: 'departed' }, 1);
    mpOnControl({ t: 'mesh-failed', peer: 3 }, 1);
    assert.equal(failedPeers.length, 0, 'A stale failure for a departed peer cannot evict another player');
    for (const player of [0, 1, 2]) mpReadyFlags[player] = true;
    mpOnControl({ t: 'loading', phase: 'Game files', percent: 40, stagePercent: 50, ready: false }, 2);
    assert.equal(mpLoadStates[2].percent, 40, 'Third-player download progress is retained');
    assert.equal(mpReadyFlags[2], false, 'A downloading player cannot remain ready');
    assert.equal(mp.start.disabled, true, 'Peer progress cannot enable premature Start');
    mpOnControl({ t: 'loading', phase: 'Loaded', percent: 100, stagePercent: 100, ready: true, ...hashes }, 2);
    assert.equal(mpAllLoaded(), true, 'Matching verified completion restores the dependency gate');
    for (const player of [0, 1, 2]) mpReadyFlags[player] = true;
    mpLoadStates[2].ready = false; mpCountdown(5);
    assert.equal(sent.length, 0, 'Host cannot count down while the peer is downloading');
    mpLoadStates[2].ready = true; mpLoadStates[2].engineHash = 'd'.repeat(64); mpCountdown(5);
    assert.equal(sent.length, 0, 'Different preloaded engines cannot start');
    mpLoadStates[2].engineHash = hashes.engineHash;
    mpMembers[2].peers = [0]; mpCountdown(5);
    assert.equal(sent.length, 0, 'A missing guest-to-guest link prevents Start');
    mpMembers[2].peers = [0, 1]; mpCountdown(5);
    assert.equal(mpCountingDown, true); assert.equal(mp.start.disabled, true);
    mpOnControl({ t: 'ready', ready: false, roster: 1, revisions: [0, 0, 0, 0] }, 1);
    assert.equal(mpCountingDown, false, 'Unready cancels countdown');
    mpReadyFlags.fill(true); mpOnControl({ t: 'race', race: 2, revision: 1 }, 2);
    assert.ok(mpReadyFlags.every(ready => ready === false), 'Any race change invalidates every ready flag');
    mpOnControl({ t: 'ready', ready: true, roster: 1, revisions: [0, 0, 0, 0] }, 1);
    assert.equal(mpReadyFlags[1], false, 'Stale readiness for an old race revision is rejected');
    mpOnControl({ t: 'ready', ready: true, roster: 1, revisions: [0, 0, 1, 0] }, 1);
    assert.equal(mpReadyFlags[1], true);
    const start = { t: 'start', roster: 1, revisions: [0, 0, 1, 0], slots: [{ slot: 2, race: 1 }, { slot: 0, race: 1 }, { slot: 3, race: 2 }], playerSlots: { 0: 2, 1: 0, 2: 3 } };
    mpOnControl(start, 1); assert.equal(started.length, 0, 'A guest cannot force the host to start');
    mpRole = 'join'; mpPlayer = 1; mpReadyFlags.fill(false); mpOnControl(start, 0);
    assert.equal(started.length, 0, 'Joiner refuses premature start');
    for (const player of [0, 1, 2]) mpReadyFlags[player] = true;
    mpOnControl(start, 2); assert.equal(started.length, 0, 'Only the host can start the game');
    mpOnControl({ ...start, slots: [{ slot: 0, race: 1 }, { slot: 0, race: 1 }, { slot: 3, race: 2 }] }, 0);
    assert.equal(started.length, 0, 'Duplicate player slots are rejected');
    mpOnControl(start, 0); assert.equal(started.length, 1, 'Every occupied player being ready permits a valid start');
    assert.equal(started[0][1], 0, 'Each guest receives its assigned native start slot');
    assert.equal(mpReadyFlags[3], false, 'Unoccupied map slots do not require Ready');
    mpMembers[3] = { id: 'joining', connected: false, peers: [] };
    assert.equal(mpCanStart(), false, 'A joining fourth player blocks Start');
  `);
  make(assert);
  const pickSlots = new Function(`${extract('pickStartSlots')}\nreturn pickStartSlots;`)();
  for (const count of [2, 3, 4, 8]) {
    const slots = pickSlots(count, count);
    assert.equal(new Set(slots).size, count);
    assert.ok(slots.every(slot => slot >= 0 && slot < count));
  }
  assert.throws(() => pickSlots(5, 4), /map/);
  const preparedBoot = source.match(/async function instantiateWasm\([^]*?\n\}/)?.[0];
  assert.ok(preparedBoot, 'Actual prepared engine boot function exists');
  const instantiate = new Function('fetch', 'DEV', 'BUILD', 'missionDigest', `${preparedBoot}\nreturn instantiateWasm;`)(() => { throw new Error('Unexpected fetch after Start'); }, true, 'test', () => {});
  const prepared = await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  assert.ok((await instantiate('openbw.wasm', {}, false, prepared)).instance instanceof WebAssembly.Instance, 'Prepared engine starts without a network fetch');
  console.log('Multi-player readiness, full mesh, roster/race revision, map capacity, start authority and prepared boot checks passed.');
  process.exit(0);
}

if (process.argv[2] === '--test-campaign-menu') {
  const source = readFileSync('web/openbw.js', 'utf8');
  const progress = source.match(/function campaignProgress\(\) \{[\s\S]*?\n\}/)?.[0];
  const unlocked = source.match(/function campaignUnlocked\(missionId\) \{[\s\S]*?\n\}/)?.[0];
  const progressFunctions = ['cyrb53', 'saveCampaignProgress', 'campaignScenarioName', 'saveCampaignVictory', 'campaignSequentialProgress', 'campaignProgressCode', 'campaignDecodeCode', 'campaignApplyCode', 'campaignNextMission', 'campaignEditionIds', 'campaignTutorialChoice'].map(name => source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))?.[0]);
  assert.ok(progress && unlocked, 'Actual campaign progress functions exist');
  assert.ok(progressFunctions.every(Boolean), 'Actual portable progress functions exist');
  const ids = new Function(`return ${source.match(/const campaignMissionIds = (\[[^\n]+\]);/)[1]};`)();
  const optionalIds = new Function(`return ${source.match(/const campaignOptionalMissionIds = (\[[^\n]*\]);/)[1]};`)();
  const menu = readFileSync('web/index.html', 'utf8');
  for (const id of [...ids, ...optionalIds]) assert.ok(menu.includes(`<option value="${id}">`), `Implemented mission ${id} is available in the actual menu`);
  const stored = new Map();
  const localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  const functions = (debug, missionIds = ids, optionalMissionIds = optionalIds) => new Function('localStorage', 'campaignMissionIds', 'campaignOptionalMissionIds', 'campaignSupportedMissionIds', 'campaignProgressKey', 'campaignLegacyProgressKey', 'campaignDebug', 'campaignCodeLimit', `${progress}\n${unlocked}\n${progressFunctions.join('\n')}\nreturn { progress: campaignProgress, unlocked: campaignUnlocked, code: campaignProgressCode, decode: campaignDecodeCode, apply: campaignApplyCode, sequential: campaignSequentialProgress, save: saveCampaignProgress, win: saveCampaignVictory, next: campaignNextMission, edition: campaignEditionIds, tutorial: campaignTutorialChoice };`)(localStorage, missionIds, optionalMissionIds, [...missionIds, ...optionalMissionIds], 'v2', 'v1', debug, 70);
  const normal = functions(false);
  const firstMissions = ids.filter(id => id === 'terran01' || id === 'bwprotoss01');
  assert.deepEqual(ids.filter(normal.unlocked), firstMissions, 'Each edition starts independently');
  assert.ok(Object.values(normal.progress().victories).every(value => value === false), 'Missing victory flags default false');
  assert.ok(optionalIds.includes('tutorial') && !ids.includes('tutorial'), 'Boot Camp remains outside numbered story positions');
  assert.equal(normal.unlocked('tutorial'), true, 'The original tutorial is available without story prerequisites');
  assert.equal(normal.unlocked('bwzergbonus'), false, 'An available tutorial does not expose Dark Origin');
  assert.ok(menu.indexOf('<option value="tutorial">') < menu.indexOf('<option value="terran01">'), 'Boot Camp is visibly placed before Wasteland');
  assert.deepEqual(normal.tutorial('terran01'), { mission: 'tutorial', label: 'Play Tutorial', primary: 'Skip Tutorial' });
  assert.deepEqual(normal.tutorial('tutorial'), { mission: 'terran01', label: 'Skip to Wasteland', primary: 'Play Tutorial' });
  assert.equal(normal.tutorial('bwprotoss01'), null, 'Brood War does not acquire an invented duplicate tutorial');
  const tutorialProgress = JSON.stringify([...stored]);
  const tutorialCode = normal.code(normal.sequential());
  normal.win('tutorial');
  assert.equal(normal.progress().victories.tutorial, true);
  assert.equal(normal.progress().victories.terran01, false);
  assert.equal(normal.unlocked('terran01'), true);
  assert.equal(normal.unlocked('terran02'), false, 'Tutorial completion cannot bypass Wasteland');
  assert.equal(normal.code(normal.sequential()), tutorialCode, 'Tutorial completion does not shift portable numbered progress');
  assert.equal(normal.next('tutorial'), 'terran01', 'Original tutorial chronology continues into Wasteland');
  assert.equal(normal.tutorial('terran01'), null, 'Completed tutorial profiles continue their numbered story without another invitation');
  assert.equal(normal.edition('sc', false).length, 30);
  assert.equal(functions(true).tutorial('tutorial'), null, 'Debug loading does not offer a normal tutorial-choice action');
  assert.throws(() => functions(true).win('tutorial'), /read-only/);
  stored.clear();
  for (const [key, value] of JSON.parse(tutorialProgress)) stored.set(key, value);
  const menuAddressFunction = source.match(/function campaignMenuAddress\([^]*?\n\}/)?.[0];
  assert.ok(menuAddressFunction);
  const menuAddress = new Function('location', 'campaignOptionalMissionIds', 'campaignDebug', `${menuAddressFunction}\nreturn campaignMenuAddress;`)({ origin: 'https://openbw.test', pathname: '/' }, optionalIds, false);
  assert.equal(menuAddress('tutorial').searchParams.get('mission'), 'tutorial', 'Returning from training retains its selection and Resume entry');
  assert.equal(menuAddress('tutorial').searchParams.has('autostart'), false, 'Tutorial menu return cannot relaunch the mission automatically');
  stored.set('v1', JSON.stringify({ version: 1, completed: ['terran04', 'terran05', 'terran09'] }));
  assert.equal(normal.progress().completed.length, 3, 'Existing recorded victories are preserved');
  assert.deepEqual(ids.filter(normal.unlocked), firstMissions, 'Out-of-order wins cannot bypass missing prior victories');
  assert.equal(normal.progress().victories.terran01, false, 'Migration does not fabricate skipped victories');
  assert.equal(JSON.parse(stored.get('v2')).victories.terran09, true, 'Old win records migrate to explicit flags');
  stored.set('v2', JSON.stringify({ version: 2, victories: { terran01: true, terran02: true, terran03: true, terran04: 'true' } }));
  assert.deepEqual(ids.filter(normal.unlocked), ids.slice(0, 4).concat(ids.includes('bwprotoss01') ? ['bwprotoss01'] : []), 'Only true preceding victory flags unlock the next mission');
  const beforeDebug = JSON.stringify([...stored]);
  assert.deepEqual(ids.filter(functions(true).unlocked), ids, 'Debug loading exposes every implemented mission');
  assert.equal(JSON.stringify([...stored]), beforeDebug, 'Debug unlocking does not write progress');
  stored.set('v2', '{invalid');
  assert.deepEqual(ids.filter(normal.unlocked), firstMissions, 'Corrupt new progress cannot resurrect old win records');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 9).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg01'), false, 'Zerg continuation cannot bypass the final Terran victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 10).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg01'), true, 'Completing the Terran campaign unlocks the first Zerg mission');
  assert.equal(normal.unlocked('zerg02'), false, 'Egression cannot bypass the Among the Ruins victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 11).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg02'), true, 'Completing Among the Ruins unlocks Egression');
  assert.equal(normal.unlocked('zerg03'), false, 'The New Dominion requires the Egression victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 12).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg03'), true, 'Completing Egression unlocks The New Dominion');
  assert.equal(normal.unlocked('zerg04'), false, 'Agent of the Swarm requires The New Dominion victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 13).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg04'), true, 'Completing The New Dominion unlocks Agent of the Swarm');
  assert.equal(normal.unlocked('zerg05'), false, 'The Amerigo requires the Agent of the Swarm victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 14).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg05'), true, 'Completing Agent of the Swarm unlocks The Amerigo');
  assert.equal(normal.unlocked('zerg06'), false, 'The Dark Templar requires The Amerigo victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 15).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg06'), true, 'Completing The Amerigo unlocks The Dark Templar');
  assert.equal(normal.unlocked('zerg07'), false, 'The Culling requires The Dark Templar victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 16).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg07'), true, 'Completing The Dark Templar unlocks The Culling');
  assert.equal(normal.unlocked('zerg08'), false, 'Eye for an Eye requires The Culling victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 17).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg08'), true, 'Completing The Culling unlocks Eye for an Eye');
  assert.equal(normal.unlocked('zerg09'), false, 'The Invasion of Aiur requires the Eye for an Eye victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 18).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg09'), true, 'Completing Eye for an Eye unlocks The Invasion of Aiur');
  assert.equal(normal.unlocked('zerg10'), false, 'Full Circle requires The Invasion of Aiur victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 19).map(id => [id, true])) }));
  assert.equal(normal.unlocked('zerg10'), true, 'Completing The Invasion of Aiur unlocks Full Circle');
  assert.equal(normal.unlocked('protoss01'), false, 'First Strike requires the final Zerg victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 20).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss01'), true, 'Completing Full Circle unlocks the Protoss campaign');
  assert.equal(normal.unlocked('protoss02'), false, 'Into the Flames requires the First Strike victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 21).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss02'), true, 'Completing First Strike unlocks Into the Flames');
  assert.equal(normal.unlocked('protoss03'), false, 'Higher Ground requires the Into the Flames victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 22).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss03'), true, 'Completing Into the Flames unlocks Higher Ground');
  assert.equal(normal.unlocked('protoss04'), false, 'The Hunt for Tassadar requires the Higher Ground victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 23).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss04'), true, 'Completing Higher Ground unlocks The Hunt for Tassadar');
  assert.equal(normal.unlocked('protoss05'), false, 'Choosing Sides requires The Hunt for Tassadar victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 24).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss05'), true, 'Completing The Hunt for Tassadar unlocks Choosing Sides');
  assert.equal(normal.unlocked('protoss06'), false, 'Into the Darkness requires Choosing Sides victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 25).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss06'), true, 'Completing Choosing Sides unlocks Into the Darkness');
  assert.equal(normal.unlocked('protoss07'), false, 'Homeland requires Into the Darkness victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 26).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss07'), true, 'Completing Into the Darkness unlocks Homeland');
  assert.equal(normal.unlocked('protoss08'), false, 'The Trial of Tassadar requires Homeland victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 27).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss08'), true, 'Completing Homeland unlocks The Trial of Tassadar');
  assert.equal(normal.unlocked('protoss09'), false, 'Shadow Hunters requires The Trial of Tassadar victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 28).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss09'), true, 'Completing The Trial of Tassadar unlocks Shadow Hunters');
  assert.equal(normal.unlocked('protoss10'), false, 'Eye of the Storm requires Shadow Hunters victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(ids.slice(0, 29).map(id => [id, true])) }));
  assert.equal(normal.unlocked('protoss10'), true, 'Completing Shadow Hunters unlocks Eye of the Storm');
  stored.clear();
  const expansionMissions = ids.filter(id => id.startsWith('bw'));
  const expansion = functions(false, ids.filter(id => !id.startsWith('bw')).concat(expansionMissions));
  assert.equal(expansion.unlocked('bwprotoss01'), true, 'Brood War does not require original campaign completion');
  assert.equal(expansion.unlocked('bwprotoss02'), false, 'Brood War remains sequential internally');
  assert.equal(expansion.unlocked('bwprotoss04'), false, 'A later expansion mission stays locked');
  assert.equal(expansion.unlocked('bwprotoss05'), false, 'The fifth expansion mission stays locked');
  assert.equal(expansion.unlocked('bwprotoss06'), false, 'Return to Char requires all five preceding victories');
  assert.equal(expansion.unlocked('bwprotoss07'), false, 'The Insurgent requires all six preceding victories');
  stored.set('v2', JSON.stringify({ version: 2, victories: { bwprotoss01: true, bwprotoss03: true } }));
  assert.equal(expansion.unlocked('bwprotoss02'), true);
  assert.equal(expansion.unlocked('bwprotoss03'), false, 'A later victory cannot bypass an expansion prerequisite');
  assert.equal(expansion.unlocked('bwprotoss04'), false, 'A later victory cannot bypass preceding expansion missions');
  assert.equal(expansion.unlocked('bwprotoss05'), false, 'A later victory cannot bypass preceding expansion missions');
  assert.equal(expansion.unlocked('bwprotoss06'), false, 'A later victory cannot bypass preceding expansion missions');
  assert.equal(expansion.unlocked('bwprotoss07'), false, 'A later victory cannot bypass preceding expansion missions');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 5).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwprotoss06'), true, 'Completing The Battle of Braxis unlocks Return to Char');
  assert.equal(expansion.unlocked('bwprotoss07'), false, 'The Insurgent stays locked until Return to Char is complete');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 6).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwprotoss07'), true, 'Completing Return to Char unlocks The Insurgent');
  assert.equal(expansion.unlocked('bwprotoss08'), false, 'Countdown requires all seven preceding victories');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 7).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwprotoss08'), true, 'Completing The Insurgent unlocks Countdown');
  assert.equal(expansion.unlocked('bwterran01'), false, 'The UED episode retains its preceding expansion victory requirement');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 8).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran01'), true, 'Completing Countdown unlocks UED First Strike');
  assert.equal(expansion.unlocked('bwterran02'), false, 'Dylarian requires UED First Strike victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 9).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran02'), true, 'Completing UED First Strike unlocks Dylarian');
  assert.equal(expansion.unlocked('bwterran03'), false, 'Tarsonis requires Dylarian victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 10).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran03'), true, 'Completing Dylarian unlocks Tarsonis');
  assert.equal(expansion.unlocked('bwterran04'), false, 'Korhal requires Tarsonis victory');
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 11).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran04'), true, 'Completing Tarsonis unlocks Korhal');
  assert.equal(expansion.unlocked('bwterran05'), false, "Emperor's Fall requires Korhal victory");
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 12).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran05'), true);
  assert.equal(expansion.unlocked('bwterran06'), false);
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 13).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran06'), true, "Either Emperor's Fall variant clears the single preceding story position");
  assert.equal(expansion.unlocked('bwterran07'), false);
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 14).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran07'), true, "Patriot's Blood requires Emperor's Flight victory");
  assert.equal(expansion.unlocked('bwterran08'), false);
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 15).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwterran08'), true, "The Episode V finale requires Patriot's Blood victory");
  assert.equal(expansionMissions.filter(id => id.startsWith('bwterran')).length, 8, 'Episode V contains eight story positions and one forked asset pair');
  assert.equal(expansion.unlocked('bwzerg01'), false);
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 16).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwzerg01'), true, 'Episode VI follows completion of Episode V within Brood War');
  assert.equal(expansion.unlocked('bwzerg02'), false);
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 17).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwzerg02'), true);
  assert.equal(expansion.unlocked('bwzerg03'), false);
  stored.set('v2', JSON.stringify({ version: 2, victories: Object.fromEntries(expansionMissions.slice(0, 18).map(id => [id, true])) }));
  assert.equal(expansion.unlocked('bwzerg03'), true);
  assert.equal(expansion.unlocked('bwzerg04'), false);
  for (const suffix of 'abcdef') {
    normal.win('bwzerg03', `Zerg04${suffix}.scx`);
    assert.equal(functions(false).progress().nextScenarios.bwzerg03, `Zerg04${suffix}.scx`, 'Each original optional-infestation route survives a progress reload');
  }
  assert.equal(expansion.unlocked('bwzerg04'), true, 'Any original Kel-Morian route unlocks the one Liberation story position');
  assert.equal(expansion.unlocked('bwzerg05'), false);
  normal.win('bwzerg04', 'Zerg05.scx');
  assert.equal(expansion.unlocked('bwzerg05'), true, 'Every Liberation variant clears the same prerequisite for True Colors');
  assert.equal(expansion.unlocked('bwzerg06'), false);
  normal.win('bwzerg05');
  assert.equal(expansion.unlocked('bwzerg06'), true, 'Fury of the Swarm follows True Colors without adding extra variant clears');
  assert.equal(expansion.unlocked('bwzerg07'), false);
  normal.win('bwzerg06');
  assert.equal(expansion.unlocked('bwzerg07'), true, 'Drawing of the Web follows Fury of the Swarm');
  assert.equal(expansion.unlocked('bwzerg08'), false);
  normal.win('bwzerg07');
  assert.equal(expansion.unlocked('bwzerg08'), true, 'To Slay the Beast follows Drawing of the Web');
  assert.equal(expansion.unlocked('bwzerg09'), false);
  normal.win('bwzerg08');
  assert.equal(expansion.unlocked('bwzerg09'), true, 'The Reckoning follows To Slay the Beast');
  assert.equal(expansion.unlocked('bwzerg10'), false);
  normal.win('bwzerg09', 'Zerg10.scx');
  assert.equal(expansion.unlocked('bwzerg10'), true, 'Omega requires the numbered Reckoning victory rather than the optional secret mission');
  assert.equal(normal.unlocked('bwzergbonus'), false);
  assert.equal(normal.next('bwzerg10'), null, 'The campaign finale has no invented next mission');
  assert.equal(expansion.unlocked('terran02'), false, 'Expansion victories do not unlock original missions');
  assert.equal(expansion.sequential(), 0, 'Expansion-only victories do not fabricate original portable progress');
  assert.ok(menu.includes('id="campaign-edition"') && menu.includes('<option value="bw">Brood War</option>'), 'Actual menu offers an edition switch');
  const beforeBranches = stored.get('v2');
  normal.win('bwterran04', 'Terran05a.scx');
  assert.equal(functions(false).progress().nextScenarios.bwterran04, 'Terran05a.scx', 'The original air-objective route survives progress reload');
  normal.win('bwterran04', 'Terran05b.scx');
  assert.equal(normal.progress().nextScenarios.bwterran04, 'Terran05b.scx', 'A later valid victory updates the original silo-objective route');
  assert.equal(normal.apply(normal.code(30)), true);
  assert.equal(normal.progress().nextScenarios.bwterran04, 'Terran05b.scx', 'Forward progress-code import preserves local story branches');
  const beforeSecret = stored.get('v2');
  const finalIds = ids.includes('bwzerg10') ? ids : [...ids, 'bwzerg10'];
  const secret = functions(false, finalIds, ['bwzergbonus']);
  assert.equal(secret.unlocked('bwzergbonus'), false, 'The secret mission is not an ordinary numbered unlock');
  secret.win('bwzerg09', 'Zerg10.scx');
  assert.equal(secret.unlocked('bwzergbonus'), false);
  assert.equal(secret.next('bwzerg09', 'Zerg10.scx'), 'bwzerg10', 'The ordinary source route leads directly to Omega');
  secret.win('bwzerg09', 'Bonus.scx');
  assert.equal(secret.unlocked('bwzergbonus'), true);
  assert.equal(functions(false, finalIds, ['bwzergbonus']).progress().bonusUnlocked, true, 'The source-earned secret unlock survives reload');
  assert.equal(secret.next('bwzerg09', 'Bonus.scx'), 'bwzergbonus');
  assert.equal(secret.next('bwzergbonus', 'Zerg10.scx'), 'bwzerg10');
  const numbered = secret.sequential();
  secret.win('bwzergbonus', 'Zerg10.scx');
  assert.equal(secret.sequential(), numbered, 'An optional victory cannot shift numbered progress codes');
  secret.win('bwzerg09', 'Zerg10.scx');
  assert.equal(secret.unlocked('bwzergbonus'), true, 'A later slower replay cannot erase an earned secret unlock');
  assert.equal(secret.edition('bw', false).includes('bwzergbonus'), false, 'Optional completion is excluded from numbered campaign totals');
  assert.equal(secret.edition('bw').includes('bwzergbonus'), true);
  stored.set('v2', JSON.stringify({ version: 2, victories: {} }));
  assert.equal(secret.apply(secret.code(70)), true);
  assert.equal(secret.unlocked('bwzergbonus'), false, 'Even a future numbered resume code cannot invent the conditional secret unlock');
  assert.equal(secret.progress().victories.bwzergbonus, false);
  stored.set('v2', JSON.stringify({ version: 2, victories: { bwzerg09: true }, nextScenarios: { bwzerg09: 'Bonus.scx' } }));
  assert.equal(secret.unlocked('bwzergbonus'), true, 'Existing canonical branch records restore their earned unlock without a new flag');
  stored.set('v2', JSON.stringify({ version: 2, victories: {}, bonusUnlocked: true }));
  assert.equal(secret.unlocked('bwzergbonus'), false, 'An isolated malformed unlock cannot bypass the prerequisite victory');
  const beforeDebugSecret = stored.get('v2');
  assert.equal(functions(true, finalIds, ['bwzergbonus']).unlocked('bwzergbonus'), true);
  assert.throws(() => functions(true, finalIds, ['bwzergbonus']).win('bwzerg09', 'Bonus.scx'), /read-only/);
  assert.equal(stored.get('v2'), beforeDebugSecret);
  stored.set('v2', beforeSecret);
  const beforeInvalidBranch = JSON.stringify([...stored]);
  for (const invalid of ['../Terran05a.scx', 'https://example.com/Terran05a.scx', 0]) assert.throws(() => normal.win('bwterran04', invalid), /next scenario/);
  assert.throws(() => functions(true).win('bwterran04', 'Terran05a.scx'), /read-only/);
  assert.equal(JSON.stringify([...stored]), beforeInvalidBranch, 'Invalid filenames and debug wins cannot change stored branch progress');
  stored.set('v2', JSON.stringify({ version: 2, victories: { bwterran04: true }, nextScenarios: { bwterran04: '../Terran05a.scx' } }));
  assert.deepEqual(normal.progress().nextScenarios, {});
  stored.set('v2', beforeBranches);
  assert.ok(ids.includes('bwterran05') && !ids.includes('bwterran05a') && !ids.includes('bwterran05b'), "Both Emperor's Fall variants occupy one ordered story position");
  const assetFunction = source.match(/function campaignSelectedAsset\([^]*?\n\}/)?.[0];
  assert.ok(assetFunction);
  const asset = (search, nextScenarios = {}, savedVariant, mission = 'bwterran05') => new Function('location', 'campaignVariants', 'resolveCampaignMission', 'campaignProgress', `${assetFunction}\nreturn campaignSelectedAsset(${JSON.stringify(mission)}, ${JSON.stringify(savedVariant)});`)({ search }, campaignVariants, resolveCampaignMission, () => ({ nextScenarios }));
  assert.equal(asset('').assetId, 'bwterran05a', 'Missing imported branch data uses the original default route');
  assert.equal(asset('', { bwterran04: 'Terran05a.scx' }).assetId, 'bwterran05a');
  assert.equal(asset('', { bwterran04: 'Terran05b.scx' }).assetId, 'bwterran05b');
  assert.equal(asset('?mission=bwterran05&variant=Terran05b.scx').assetId, 'bwterran05b', 'Pinned variant URLs preserve Retry and bookmarks');
  assert.equal(asset('?mission=bwterran05&variant=Terran05a.scx', { bwterran04: 'Terran05a.scx' }, 'Terran05b.scx').assetId, 'bwterran05b', 'A saved variant overrides a changed parent route or URL');
  assert.throws(() => asset('?mission=bwterran05&variant=../Terran05b.scx'), /variant/);
  const validateFunction = source.match(/function validateMissionManifest\([^]*?\n\}/)?.[0];
  assert.ok(validateFunction);
  const validateManifest = new Function('campaignSupportedMissionIds', 'resolveCampaignMission', 'location', `${validateFunction}\nreturn validateMissionManifest;`)([...ids, ...optionalIds], resolveCampaignMission, { href: 'https://openbw.test/', origin: 'https://openbw.test' });
  const manifests = ['a', 'b'].map((suffix, index) => ({ schemaVersion: 1, contentVersion: 1, id: 'bwterran05', variant: `Terran05${suffix}.scx`, title: `Emperor's Fall ${suffix}`, humanSlot: 6, race: 1, requirements: [], files: [], pack: { url: `data/campaign/bwterran05${suffix}.mpq`, bytes: 128, sha256: String(index + 1).repeat(64) } }));
  for (const manifest of manifests) validateManifest(manifest, 'bwterran05', manifest.variant);
  assert.throws(() => validateManifest(manifests[1], 'bwterran05', 'Terran05a.scx'), /variant/);
  assert.throws(() => validateManifest({ ...manifests[0], pack: manifests[1].pack }, 'bwterran05', 'Terran05a.scx'), /location/);
  const variantSave = sealCampaignSave({ mission: 'bwterran05', variant: 'Terran05b.scx', title: manifests[1].title, ticks: 1, frame: 1, checksum: 0, savedAt: 1, packHash: manifests[1].pack.sha256, engineHash: '0'.repeat(64), assetHashes: Array(3).fill('0'.repeat(14)), turns: [], view: { camera: [0, 0], selection: [] } });
  assert.equal(validateCampaignSave(variantSave).variant, 'Terran05b.scx');
  const tutorialSave = sealCampaignSave({ ...variantSave, mission: 'tutorial', variant: undefined, title: 'Boot Camp' });
  assert.equal(validateCampaignSave(tutorialSave).mission, 'tutorial', 'Optional tutorial saves use the normal bounded journal and compatibility validation');
  assert.throws(() => validateCampaignSave(variantSave, { ...variantSave, variant: 'Terran05a.scx' }), /different mission or variant/);
  assert.throws(() => validateCampaignSave(sealCampaignSave({ ...variantSave, variant: undefined })), /variant/);
  assert.throws(() => validateCampaignSave(sealCampaignSave({ ...variantSave, mission: 'bwterran05b' })), /Invalid saved game/);
  assert.deepEqual(ids.filter(id => id.startsWith('bwzerg04')), ['bwzerg04'], 'Six Liberation assets occupy one story position');
  assert.equal(asset('', {}, undefined, 'bwzerg04').assetId, 'bwzerg04a', 'Missing imported infestation history uses the zero-infested-base source default');
  const liberationManifests = [...'abcdef'].map((suffix, index) => ({ ...manifests[0], id: 'bwzerg04', humanSlot: 3, race: 0, variant: `Zerg04${suffix}.scx`, pack: { url: `data/campaign/bwzerg04${suffix}.mpq`, bytes: 128, sha256: String(index + 1).repeat(64) } }));
  for (const manifest of liberationManifests) {
    const suffix = manifest.variant.at(-5);
    assert.equal(asset('', { bwzerg03: manifest.variant }, undefined, 'bwzerg04').assetId, `bwzerg04${suffix}`);
    assert.equal(asset(`?mission=bwzerg04&variant=${manifest.variant}`, {}, undefined, 'bwzerg04').assetId, `bwzerg04${suffix}`, 'Retry pins every Liberation variant');
    validateManifest(manifest, 'bwzerg04', manifest.variant);
    const save = sealCampaignSave({ ...variantSave, mission: 'bwzerg04', variant: manifest.variant, packHash: manifest.pack.sha256 });
    assert.equal(validateCampaignSave(save).variant, manifest.variant);
    assert.equal(asset('?mission=bwzerg04&variant=Zerg04a.scx', { bwzerg03: 'Zerg04a.scx' }, save.variant, 'bwzerg04').scenario, save.variant, 'Resume preserves the saved original variant after predecessor replay');
    for (const other of liberationManifests.filter(other => other !== manifest)) {
      assert.throws(() => validateManifest(manifest, 'bwzerg04', other.variant), /variant/);
      assert.throws(() => validateCampaignSave(save, { ...save, variant: other.variant }), /different mission or variant/);
    }
    assert.throws(() => validateCampaignSave(sealCampaignSave({ ...save, variant: undefined })), /variant/);
  }
  assert.throws(() => asset('', { bwzerg03: 'Zerg04g.scx' }, undefined, 'bwzerg04'), /variant/);
  const codes = Array.from({ length: 71 }, (_, completed) => normal.code(completed));
  assert.deepEqual([0, 1, 10, 30, 56, 70].map(completed => [completed, codes[completed]]), [[0, 'b6c3c1'], [1, 'e62c8f'], [10, 'c1fe99'], [30, '9a5127'], [56, '860700'], [70, 'b2d0c9']], 'Published progress codes retain their format');
  assert.equal(new Set(codes).size, 71, 'Every sequential state through seventy missions has a unique code');
  for (let completed = 0; completed <= 70; completed++) {
    assert.match(codes[completed], /^[a-f0-9]{6}$/);
    assert.equal(normal.decode(' ' + codes[completed].toUpperCase() + ' '), completed);
  }
  for (const invalid of ['', 'AA', '12345', '1234567', 'gggggg', '000000', null]) assert.equal(normal.decode(invalid), null);
  stored.clear();
  stored.set('v2', JSON.stringify({ version: 2, victories: { terran01: true, terran04: true, terran09: true } }));
  assert.equal(normal.apply(codes[3]), true);
  assert.equal(normal.sequential(), 4, 'Imported prefix merges with existing later victories');
  assert.equal(normal.progress().victories.terran09, true, 'Import preserves out-of-order local wins');
  const ahead = JSON.stringify([...stored]);
  assert.equal(normal.apply(codes[2]), false);
  assert.equal(normal.apply(codes[4]), false);
  assert.equal(JSON.stringify([...stored]), ahead, 'Equal or older codes never rewrite local progress');
  assert.throws(() => normal.apply('gggggg'), /Invalid/);
  assert.equal(JSON.stringify([...stored]), ahead);
  assert.equal(normal.apply(codes[70]), true);
  assert.equal(normal.sequential(), 70, 'Future campaign progress survives with only ten missions currently implemented');
  const expanded = functions(false, ids.concat(Array.from({ length: 70 - ids.length }, (_, index) => 'future-' + index)));
  assert.equal(expanded.sequential(), 70, 'The same portable prefix survives expansion of the mission catalogue');
  assert.equal(expanded.progress().completed.length, 70);
  normal.save(normal.progress());
  assert.equal(functions(false).sequential(), 70, 'Ordinary victory persistence preserves portable future progress');
  assert.throws(() => functions(true).apply(codes[70]), /debug/);
  assert.equal(normal.sequential(), 70);
  assert.throws(() => normal.code(71), /Unsupported/);
  stored.set('v2', JSON.stringify({ version: 2, victories: { terran01: true, terran02: false }, importedPrefix: 70 }));
  assert.equal(normal.sequential(), 1, 'A counter contradicting an explicit missing victory cannot unlock it');
  const beforeFailedWrite = JSON.stringify([...stored]), originalWrite = localStorage.setItem;
  localStorage.setItem = () => { throw new Error('Simulated storage limit'); };
  assert.throws(() => normal.apply(codes[2]), /storage limit/);
  assert.equal(JSON.stringify([...stored]), beforeFailedWrite, 'Storage failure preserves the previous progress atomically');
  localStorage.setItem = originalWrite;
  console.log('Campaign victory flags, migration, strict unlocks, six-hex forward-only progress codes through seventy missions and debug isolation passed.');
  console.log('Progress code vectors:', JSON.stringify([0, 1, 10, 30, 56, 70].map(completed => [completed, codes[completed]])));
  process.exit(0);
}

const recoveryTest = process.argv[2] === '--test-campaign-save';
const protossSelectionTest = process.argv[2] === '--test-protoss-selection';
const zergMorphTest = process.argv[2] === '--test-zerg-morphs';
const campaign = process.argv[2] === '--test-campaign' || recoveryTest;
const missionId = campaign ? resolveCampaignMission(process.argv[3] || 'terran01').assetId : null;
if (campaign) assert.ok(campaignPackMissions.includes(missionId), 'Unsupported test mission');
const groupMinesTest = process.argv[2] === '--test-group-mines';
const defenseCommandsTest = process.argv[2] === '--test-defense-commands';
const classicHudTest = process.argv[2] === '--test-classic-hud';
const out = campaign || protossSelectionTest || zergMorphTest || groupMinesTest || defenseCommandsTest || classicHudTest || process.argv[2] === '--test-commands' ? null : process.argv[2] || 'wasm-shot.ppm';
const mission = campaign ? JSON.parse(readFileSync(`web/data/campaign/${missionId}.json`, 'utf8')) : null;

// Archive index mapping must match wasm_main.cpp's js_file_reader.
const files = [
  readFileSync('web/data/STARDAT.MPQ'),
  readFileSync('web/data/BROODAT.MPQ'),
  readFileSync('web/data/patch_rt.mpq'),
  readFileSync(defenseCommandsTest ? 'web/data/campaign/terran03.mpq' : campaign ? `web/data/campaign/${missionId}.mpq` : 'web/maps/Weave_v1.scx'),
];

const defenseFixtures = [
  ['Missile Turret', 124, 224, 2368, 42],
  ['Sunken Colony', 146, 768, 480, 124],
  ['Spore Colony', 144, 1568, 608, 42],
  ['Photon Cannon', 162, 928, 2720, 124],
];
if (defenseCommandsTest) {
  const sections = scenarioSections(readPlainMissionPack(files[3])('staredit/scenario.chk'));
  sections.get('TRIG').fill(0);
  sections.get('MBRF').fill(0);
  const placements = [[214, 1, 224, 2368], [125, 1, 112, 2304], [156, 1, 1056, 2752]];
  for (const [, type, worldX, worldY, targetType] of defenseFixtures)
    placements.push([type, 1, worldX, worldY], [targetType, 4, worldX + 96, worldY], [targetType, 4, worldX, worldY + 96]);
  const units = sections.get('UNIT').fill(0);
  for (let offset = 0; offset < units.length; offset += 36) {
    const [type, owner, worldX, worldY] = placements[offset / 36] ?? placements[0];
    units.writeUInt16LE(worldX, offset + 4);
    units.writeUInt16LE(worldY, offset + 6);
    units.writeUInt16LE(type, offset + 8);
    units[offset + 16] = owner;
  }
}

const wasi = new WASI({ version: 'preview1', args: ['openbw'], preopens: {} });

let memory;
const missionSoundLoads = [];
const soundPlays = [];
let soundClockOffset = 0n;
const env = {
  js_file_size: (index) => files[index].length,
  js_read_data: (index, dst, offset, n) => {
    const mem = new Uint8Array(memory.buffer);
    mem.set(files[index].subarray(offset, offset + n), dst);
  },
  // no audio in headless Node — stubs so instantiation doesn't fail
  js_sound_load: (pointer, size) => {
    if (!campaign && !zergMorphTest) return -1;
    missionSoundLoads.push({ pointer, size });
    return missionSoundLoads.length - 1;
  }, js_sound_play: (...args) => { soundPlays.push(args); }, js_sound_is_playing: () => 0,
  js_sound_stop: () => {}, js_sound_set_volume: () => {},
};

const module = await WebAssembly.compile(readFileSync('web/openbw.wasm'));
const wasiImports = wasi.getImportObject();
const readClock = wasiImports.wasi_snapshot_preview1.clock_time_get;
wasiImports.wasi_snapshot_preview1.clock_time_get = (clock, precision, output) => {
  const result = readClock(clock, precision, output);
  if (!result && soundClockOffset) {
    const data = new DataView(memory.buffer);
    data.setBigUint64(output, data.getBigUint64(output, true) + soundClockOffset, true);
  }
  return result;
};
const instance = await WebAssembly.instantiate(module, {
  ...wasiImports,
  env,
});
memory = instance.exports.memory;
wasi.initialize(instance);   // reactor: runs ctors + libc init

const recordedTurns = [];
let recordedTicks = 0, recording = false;
const nativeExports = instance.exports;
const x = recoveryTest ? {
  ...nativeExports,
  openbw_mission_begin() { nativeExports.openbw_mission_begin(); recording = true; },
  openbw_step() { nativeExports.openbw_step(); if (recording) recordedTicks++; },
  openbw_apply(owner, length) {
    recordedTurns.push({ tick: recordedTicks, owner, bytes: new Uint8Array(memory.buffer, nativeExports.openbw_in_ptr(length), length).slice() });
    nativeExports.openbw_apply(owner, length);
  },
} : nativeExports;
if (defenseCommandsTest) x.openbw_init_campaign(1280, 800, 1, 1, 0);
else if (campaign) x.openbw_init_campaign(1280, 800, mission.race, mission.humanSlot, mission.createStartingUnits ? 1 : 0);
else x.openbw_init(1280, 800, zergMorphTest ? 0 : protossSelectionTest ? 2 : 1, 0 /*slot*/);
if (!campaign) for (let i = 0; i < 4; i++) x.openbw_step();
x.openbw_render(0);

if (out) {
  const w = x.openbw_framebuffer_width();
  const h = x.openbw_framebuffer_height();
  const ptr = x.openbw_framebuffer();
  const fb = new Uint8Array(memory.buffer, ptr, w * h * 4);

  // RGBA -> PPM (P6)
  const header = Buffer.from(`P6\n${w} ${h}\n255\n`, 'ascii');
  const body = Buffer.alloc(w * h * 3);
  for (let i = 0, j = 0; i < w * h; i++) {
    body[j++] = fb[i * 4 + 0];
    body[j++] = fb[i * 4 + 1];
    body[j++] = fb[i * 4 + 2];
  }
  writeFileSync(out, Buffer.concat([header, body]));
  console.log(`wrote ${out} (${w}x${h})`);
} else if (campaign) {
  testCampaign();
  if (recoveryTest) {
    if (missionId === 'terran03') {
      for (let tick = 0; tick < 4000; tick++) {
        x.openbw_step();
        const events = readRecoveryString(x.openbw_mission_events()).trim();
        if (events) x.openbw_mission_ack(Number(events.split('\n').at(-1).split('\t')[1]));
      }
      assert.ok(x.openbw_frame() >= 4000, 'Desperate Alliance recovery includes active regional attack selection, not just its introduction');
    }
    const expectedChecksum = x.openbw_checksum();
    const expectedUnits = readRecoveryString(x.openbw_debug_units());
    const expectedNextScenario = readRecoveryString(x.openbw_mission_string(x.openbw_mission_next_scenario()));
    const saved = validateCampaignSave(JSON.parse(JSON.stringify(sealCampaignSave({
      mission: mission.id, ...(mission.variant ? { variant: mission.variant } : {}), title: mission.title, ticks: recordedTicks, frame: x.openbw_frame(), checksum: expectedChecksum >>> 0, savedAt: Date.now(),
      packHash: mission.pack.sha256, engineHash: createHash('sha256').update(readFileSync('web/openbw.wasm')).digest('hex'),
      assetHashes: files.slice(0, 3).map(bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 14)),
      turns: recordedTurns.map(turn => ({ tick: turn.tick, bytes: Array.from(turn.bytes) })), view: { camera: [0, 0], selection: [] },
    }))));
    assert.throws(() => validateCampaignSave({ ...saved, checksum: saved.checksum ^ 1 }), /integrity|Invalid/, 'Corrupt save cannot load');
    const updated = { ...saved, engineHash: '0'.repeat(64) };
    const verifyUpdate = { allowEngineMismatch: true };
    assert.throws(() => validateCampaignSave(saved, updated), /requires the engine/, 'An engine mismatch needs an explicit verification attempt');
    assert.equal(validateCampaignSave(saved, updated, verifyUpdate), saved);
    assert.throws(() => validateCampaignSave(saved, { ...updated, packHash: '0'.repeat(64) }, verifyUpdate), /original mission data/);
    assert.throws(() => validateCampaignSave(saved, { ...updated, assetHashes: ['0'.repeat(14), ...updated.assetHashes.slice(1)] }, verifyUpdate), /original game data files/);
    const resumedWasi = new WASI({ version: 'preview1', args: ['openbw'], preopens: {} });
    const resumed = await WebAssembly.instantiate(module, { ...resumedWasi.getImportObject(), env });
    memory = resumed.exports.memory;
    resumedWasi.initialize(resumed);
    const restored = resumed.exports;
    restored.openbw_init_campaign(1280, 800, mission.race, mission.humanSlot, mission.createStartingUnits ? 1 : 0);
    restored.openbw_mission_begin();
    let turn = 0;
    for (let tick = 0; tick < saved.ticks; tick++) {
      while (saved.turns[turn]?.tick === tick) {
        const command = saved.turns[turn++];
        const input = restored.openbw_in_ptr(command.bytes.length);
        new Uint8Array(memory.buffer).set(command.bytes, input);
        restored.openbw_apply(mission.humanSlot, command.bytes.length);
      }
      restored.openbw_step();
      const events = readRecoveryString(restored.openbw_mission_events()).trim();
      if (events) restored.openbw_mission_ack(Number(events.split('\n').at(-1).split('\t')[1]));
    }
    const recoveredFrame = restored.openbw_frame(), recoveredChecksum = restored.openbw_checksum();
    verifyCampaignReplay(saved, recoveredFrame, recoveredChecksum, turn);
    assert.throws(() => verifyCampaignReplay(saved, recoveredFrame, recoveredChecksum ^ 1, turn), /did not match/);
    assert.throws(() => verifyCampaignReplay(saved, recoveredFrame + 1, recoveredChecksum, turn), /did not match/);
    assert.throws(() => verifyCampaignReplay(saved, recoveredFrame, recoveredChecksum, turn + 1), /did not match/);
    assert.equal(readRecoveryString(restored.openbw_debug_units()), expectedUnits, 'Recovered actors, ownership, positions and orders match');
    assert.equal(readRecoveryString(restored.openbw_mission_string(restored.openbw_mission_next_scenario())), expectedNextScenario, 'Recovered authored next-scenario choice matches');
    console.log(`Campaign deterministic recovery passed: ${recordedTicks} service ticks, ${recordedTurns.length} command batches.`);
  }
} else if (classicHudTest) {
  const { classicFrameShape, classicHudMetrics } = await import('./classic-hud.js');
  for (const race of [0, 1, 2]) {
    const pointer = x.openbw_classic_frame(race);
    console.log(`Classic race ${race}: ${x.openbw_classic_frame_width()}x${x.openbw_classic_frame_height()}, loaded=${!!pointer}`);
    assert.ok(pointer, 'The owned retail archives contain the original race console');
    const rgba = new Uint8Array(memory.buffer, pointer, x.openbw_classic_frame_width() * x.openbw_classic_frame_height() * 4);
    const colors = new Set();
    for (let pixel = 0; pixel < rgba.length; pixel += 4) colors.add(`${rgba[pixel]},${rgba[pixel + 1]},${rgba[pixel + 2]}`);
    assert.ok(colors.size > 16, 'Console rendering must contain actual artwork, not just opaque pixels');
    const masked = new Uint8ClampedArray(rgba);
    const shape = classicFrameShape(masked, 640, 480);
    assert.ok(shape.opening >= 40 && shape.opening <= 64, 'Each original frame has a lower center opening');
    for (const scale of [75, 100, 150]) {
      const metrics = classicHudMetrics({ scale, minimap: 100 }, 900, shape.opening);
      assert.equal(metrics.reserved, metrics.height - Math.round(shape.opening * metrics.scale));
    }
    assert.equal(masked[(320 * 640 + 300) * 4 + 3], 0, 'The center reveals the battlefield');
    let centerEdge = 315;
    while (centerEdge < 480 && !masked[(centerEdge * 640 + 320) * 4 + 3]) centerEdge++;
    const edge = (centerEdge * 640 + 320) * 4;
    assert.ok(Math.max(masked[edge], masked[edge + 1], masked[edge + 2]) > 32,
      'There must be no opaque near-black strip between terrain and the visible center frame');
    assert.ok(shape.opening >= centerEdge - 315, 'The battlefield reaches the center frame edge');
    assert.equal(masked[(388 * 640 + 320) * 4 + 3], 255, 'The black unit-information panel stays opaque');
    if (race === 1) assert.equal(centerEdge, 375, 'Terran terrain reaches through all seven navy-shadow rows');
    assert.equal(masked[(479 * 640 + 300) * 4 + 3], 255, 'The panel footer stays opaque');
    console.log(`Classic race ${race}: center opening ${shape.opening}px, footer ${165 - shape.opening}px`);
  }
  x.openbw_set_external_minimap(1);
  assert.equal(x.openbw_minimap_bounds(2), 0, 'External minimaps must not intercept clicks on the battlefield');
  x.openbw_set_minimap_size(128);
  assert.ok(x.openbw_external_minimap());
  assert.equal(x.openbw_external_minimap_width(), 128);
  assert.equal(x.openbw_external_minimap_height(), 128);
  x.openbw_external_minimap_pointer(.5, .5, 1);
  x.openbw_render(performance.now());
  assert.equal(x.openbw_camera(0), 1040 - 640);
  assert.equal(x.openbw_camera(1), 1040 - 400);
  const units = readRecoveryString(x.openbw_debug_units()).trim().split('\n').map(row => row.split('\t'));
  const worker = units.find(unit => unit[1] === 'SCV');
  x.openbw_debug_select(Number(worker[0]), 0);
  const records = () => {
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len());
    const result = [];
    for (let offset = 0; offset < bytes.length;) {
      const length = bytes[offset] | bytes[offset + 1] << 8; offset += 2;
      result.push([...bytes.subarray(offset, offset + length)]); offset += length;
    }
    return result;
  };
  x.openbw_out_clear();
  x.openbw_key(1, 0, 225); x.openbw_render(performance.now());
  x.openbw_external_minimap_pointer(.75, .25, 3);
  const smart = records().find(row => row[0] === 20);
  assert.ok(smart, 'Classic minimap right-click uses the ordinary contextual command');
  assert.equal(smart[1] | smart[2] << 8, 1552);
  assert.equal(smart[3] | smart[4] << 8, 528);
  assert.equal(smart.at(-1), 1, 'Shift-minimap orders retain queueing');
  x.openbw_key(0, 0, 225); x.openbw_render(performance.now()); x.openbw_out_clear();
  const attack = commandShortcuts(readRecoveryString(x.openbw_shortcut_card())).find(row => row.command.startsWith('attack:'));
  activateCommand(x, attack.command);
  x.openbw_external_minimap_pointer(.25, .5, 1);
  assert.equal(records().find(row => row[0] === 21)?.[9], 14, 'Armed Attack targeting through the minimap uses AttackMove');
  x.openbw_out_clear(); x.openbw_set_paused(1);
  x.openbw_external_minimap_pointer(.5, .5, 3);
  assert.equal(x.openbw_out_len(), 0, 'Paused minimap interaction cannot issue orders');
  x.openbw_set_paused(0);
  x.openbw_mouse_move(-1, -1); x.openbw_set_hud_cursor(1); x.openbw_render(performance.now());
  assert.ok(x.openbw_cursor_rgba(), 'Pointer-locked HUD interaction retains a visible cursor');
  x.openbw_set_hud_cursor(0);
  assert.equal(x.openbw_cursor_rgba(), 0);
  const recenter = () => {
    x.openbw_set_edge_scroll_direction(0);
    x.openbw_external_minimap_pointer(.5, .5, 1);
    x.openbw_render(performance.now());
  };
  const camera = () => [x.openbw_camera(0), x.openbw_camera(1)];
  recenter();
  x.openbw_mouse_move(640, 799); x.openbw_render(performance.now());
  assert.deepEqual(camera(), [400, 640], 'An external zero direction disables scrolling at the terrain edge');
  x.openbw_mouse_move(-1, -1); x.openbw_set_hud_cursor(1);
  x.openbw_render(performance.now());
  const arrow = new Uint8Array(memory.buffer, x.openbw_cursor_rgba(), x.openbw_cursor_box() ** 2 * 4).slice();
  const steps = [[0, 0], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  for (let direction = 0; direction <= 8; direction++) {
    recenter();
    const before = camera();
    x.openbw_set_edge_scroll_direction(direction); x.openbw_render(performance.now());
    assert.deepEqual(camera(), before.map((value, axis) => value + steps[direction][axis] * 16),
      `Full-window direction ${direction} preserves native scrolling speed over the HUD`);
    assert.match(readRecoveryString(x.openbw_debug_dump()), new RegExp(`edge=${direction}\\n`));
    assert.ok(x.openbw_cursor_rgba(), 'Edge-scroll cursors remain visible above the HUD');
    if (direction) {
      const pixels = new Uint8Array(memory.buffer, x.openbw_cursor_rgba(), arrow.length);
      assert.ok(pixels.some((value, index) => value !== arrow[index]), 'HUD scrolling uses its directional cursor, not the normal arrow');
    }
  }
  recenter(); x.openbw_set_hud_cursor(0);
  x.openbw_set_edge_scroll_direction(5); x.openbw_render(performance.now());
  assert.ok(x.openbw_cursor_rgba(), 'Unlocked scrolling also draws its native cursor over the console');
  x.openbw_set_paused(1);
  const pausedCamera = camera();
  x.openbw_render(performance.now());
  assert.equal(x.openbw_camera(1), pausedCamera[1] + 16, 'Camera scrolling remains available while paused');
  x.openbw_set_paused(0);
  recenter();
  x.openbw_set_edge_scroll_direction(-1);
  x.openbw_mouse_move(640, 799); x.openbw_render(performance.now());
  assert.deepEqual(camera(), [400, 656], 'Compact mode restores framebuffer-based edge scrolling');
  x.openbw_mouse_move(-1, -1); x.openbw_render(performance.now());
  x.openbw_set_external_minimap(0);
  assert.equal(x.openbw_minimap_bounds(2), 128, 'Compact minimaps restore when classic mode is disabled');
  console.log('Original race-console assets, external minimap rendering and camera input passed.');
} else if (protossSelectionTest) {
  testProtossSelection();
} else if (zergMorphTest) {
  testZergMorphs();
} else if (defenseCommandsTest) {
  testDefenseCommands();
} else {
  testCommands(groupMinesTest);
}

function readRecoveryString(pointer) {
  const bytes = new Uint8Array(memory.buffer);
  let end = pointer;
  while (bytes[end]) end++;
  return new TextDecoder().decode(bytes.subarray(pointer, end));
}

function testDefenseCommands() {
  const units = () => readRecoveryString(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
  const actorAt = (owner, worldX, worldY) => units().find(unit => Number(unit[2]) === owner && Number(unit[3]) === worldX && Number(unit[4]) === worldY);
  const targetNear = (worldX, worldY) => units().find(unit => unit[2] === '4' && Math.hypot(Number(unit[3]) - worldX, Number(unit[4]) - worldY) <= 32);
  const select = unit => { x.openbw_debug_select(Number(unit[0]), 0); x.openbw_render(0); };
  const card = () => readRecoveryString(x.openbw_card()).split('\n');
  const hitPoints = unit => {
    if (!units().some(row => row[0] === unit[0])) return 0;
    select(unit);
    return Number(card()[0].match(/\tHP (\d+)\//)?.[1]);
  };
  const click = (worldX, worldY, button = 1) => {
    const screenX = worldX - x.openbw_camera(0), screenY = worldY - x.openbw_camera(1);
    x.openbw_mouse_button(1, button, screenX, screenY, 1);
    x.openbw_mouse_button(0, button, screenX, screenY, 1);
    x.openbw_render(0);
  };
  const apply = () => {
    const bytes = Buffer.from(new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()));
    assert.ok(bytes.length, 'A defense command emits synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(1, bytes.length);
    x.openbw_out_clear();
    return bytes;
  };
  x.openbw_mission_begin();
  for (let tick = 0; tick < 4; tick++) x.openbw_step();
  select(actorAt(1, 112, 2304));
  assert.ok(card().some(row => row.includes('\tUnload\t')));
  assert.ok(!card().some(row => row.includes('\tAttack\t')), 'Bunkers retain their original unload-only commands');

  const fights = defenseFixtures.map(([name, , worldX, worldY]) => {
    const defense = actorAt(1, worldX, worldY);
    const targets = [targetNear(worldX + 96, worldY), targetNear(worldX, worldY + 96)];
    assert.equal(defense?.[1], name, `Fixture has its ${name}`);
    assert.ok(targets.every(Boolean), `${name} has two valid targets: ${JSON.stringify(units().filter(unit => unit[2] === '4'))}`);
    return { name, worldX, worldY, defense, targets };
  });
  for (const [index, button] of [[0, 1], [1, 3]]) {
    const before = fights.map(({ targets }) => hitPoints(targets[index]));
    for (const { name, worldX, worldY, defense, targets } of fights) {
      x.openbw_pan(worldX - x.openbw_camera(0) - 320, worldY - x.openbw_camera(1) - 250);
      x.openbw_mouse_move(-1, -1);
      select(defense);
      assert.deepEqual(card().slice(1).map(row => row.split('\t')[1]).sort(), ['Attack', 'Stop'], name);
      x.openbw_out_clear();
      if (!index) {
        x.openbw_key(1, 97, 4);
        x.openbw_key(0, 97, 4);
        x.openbw_render(0);
        assert.ok([1, 4].includes(x.openbw_cursor()), `${name} arms Attack with A`);
      }
      const target = units().find(row => row[0] === targets[index][0]);
      assert.ok(target, `${name}'s target is still present`);
      click(Number(target[3]), Number(target[4]), button);
      const command = apply().subarray(index ? -10 : -11);
      assert.equal(command[0], index ? 20 : 21);
      assert.equal(command.readUInt16LE(5), Number(target[0]), `${name} names the clicked unit in the order`);
      if (!index) assert.equal(command[9], 19, 'Attack on a unit sends TowerAttack');
    }
    for (let tick = 0; tick < 48; tick++) x.openbw_step();
    for (const [fightIndex, { name, worldX, worldY, targets }] of fights.entries()) {
      assert.ok(hitPoints(targets[index]) < before[fightIndex], `${name} damages the specific target ordered by ${index ? 'right-click' : 'A'}`);
      assert.ok(actorAt(1, worldX, worldY), `${name} remains stationary`);
    }
  }
  const { defense, worldX, worldY } = fights[0];
  x.openbw_pan(worldX - x.openbw_camera(0) - 320, worldY - x.openbw_camera(1) - 250);
  select(defense);
  x.openbw_key(1, 97, 4); x.openbw_key(0, 97, 4);
  click(worldX + 160, worldY - 64);
  assert.equal(apply().at(-2), 18, 'Attack on empty ground sends TowerGuard, not AttackMove');
  x.openbw_key(1, 115, 22); x.openbw_key(0, 115, 22); x.openbw_render(0);
  assert.equal(apply().at(-2), 26, 'Stop uses the normal synchronized stop command');
  console.log('Classic defense cards and native focus fire passed for all four towers; Bunkers retain Unload.');
}

function testCampaign() {
  const read = pointer => {
    const bytes = new Uint8Array(memory.buffer);
    let end = pointer;
    while (bytes[end]) end++;
    return new TextDecoder().decode(bytes.subarray(pointer, end));
  };
  const units = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
  const human = units.filter(unit => Number(unit[2]) === mission.humanSlot);
  if (missionId === 'tutorial') {
    assert.equal(mission.episode, 1); assert.equal(mission.order, 0); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Command Center', 1], ['Supply Depot', 1], ['SCV', 1], ['Marine', 16]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Zergling' && unit[2] === '3').length, 16);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'terran02') {
    assert.equal(units.length, 79, 'Expected 79 non-neutral actors, without melee starts');
    assert.equal(units.filter(unit => Number(unit[2]) === mission.humanSlot).length, 11);
    assert.equal(units.filter(unit => Number(unit[2]) === 2).length, 0, 'Raynor is naturally rescued during startup');
    assert.ok(units.some(unit => unit[1] === 'Jim Raynor' && Number(unit[2]) === mission.humanSlot));
    assert.equal(units.filter(unit => Number(unit[2]) === 3).length, 7, 'Preserve the rescuable station');
    assert.equal(units.filter(unit => Number(unit[2]) === 4).length, 61, 'Preserve original enemy units and buildings');
    console.log('Backwater initialization checks passed.');
  } else if (missionId === 'terran03') {
    assert.equal(human.length, 34, 'Preserve the original human base and army');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 16);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 3);
    const vultures = human.filter(unit => unit[1] === 'Vulture');
    assert.equal(vultures.length, 3);
    for (const touch of [0, 1]) {
      x.openbw_set_touch_controls(touch);
      for (const vulture of vultures) {
        x.openbw_debug_select(Number(vulture[0]), 0); x.openbw_render(0);
        assert.doesNotMatch(read(x.openbw_card()), /Mines \d+|\tSpider Mines\t/, 'Original Terran 3 Vultures hide mine ammunition and the ability before research');
      }
    }
    x.openbw_set_touch_controls(0); x.openbw_debug_select(0, 0); x.openbw_out_clear();
    const enemy = units.filter(unit => Number(unit[2]) === 4);
    assert.ok(enemy.length >= 135 && enemy.length <= 138, 'Original enemy force plus native Hatchery larva');
    assert.equal(enemy.filter(unit => unit[1] === 'Drone').length, 6);
    assert.equal(x.openbw_mission_countdown(), -1, 'No countdown before the original initialization action');
    console.log('Desperate Alliance initialization checks passed.');
  } else if (missionId === 'terran04') {
    assert.equal(mission.humanSlot, 0, 'Keep the original installation human slot');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 7);
    assert.equal(human.filter(unit => unit[1] === 'Firebat').length, 4);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 0, 'Installation starts without a buildable economy');
    assert.ok(human.some(unit => unit[1] === 'Jim Raynor'), 'Marine Raynor is naturally rescued at startup');
    assert.equal(x.openbw_mission_countdown(), -1, 'Installation has no survival countdown');
    console.log('Jacobs Installation initialization checks passed.');
  } else if (missionId === 'terran05') {
    assert.equal(mission.humanSlot, 0, 'Keep the original Revolution human slot');
    assert.equal(human.length, 9, 'Original eight Marines and naturally rescued Raynor');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 8);
    assert.ok(human.some(unit => unit[1] === 'Jim Raynor'));
    x.openbw_debug_select(Number(human.find(unit => unit[1] === 'Marine')[0]), 0); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /\tStim Pack\t0\t/, 'Original Revolution Marines cannot use Stim before research');
    x.openbw_debug_select(0, 0); x.openbw_out_clear();
    assert.ok(units.some(unit => unit[1] === 'Sarah Kerrigan' && Number(unit[2]) === 2), 'Kerrigan awaits separate proximity rescue');
    assert.ok(units.some(unit => unit[1] === 'Command Center' && Number(unit[2]) === 3), 'Antigan base retains its original neutral owner');
    assert.equal(x.openbw_mission_countdown(), -1, 'Revolution has no survival countdown');
    console.log('Revolution initialization checks passed.');
  } else if (missionId === 'terran06') {
    assert.equal(mission.humanSlot, 0, 'Keep the original Norad II human slot');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 4);
    assert.equal(human.filter(unit => unit[1] === 'Firebat').length, 1);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 2);
    assert.ok(human.some(unit => unit[1] === 'Jim Raynor'));
    assert.ok(units.some(unit => unit[1].includes('Norad') && Number(unit[2]) === 2), 'Original crashed flagship remains separately rescuable');
    assert.equal(x.openbw_mission_countdown(), -1, 'Norad II has no countdown');
    console.log('Norad II initialization checks passed.');
  } else if (missionId === 'terran07') {
    assert.equal(mission.humanSlot, 0, 'Keep the original Trump Card human slot');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 11);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 5);
    assert.equal(human.filter(unit => unit[1] === 'Science Vessel').length, 1);
    assert.ok(human.some(unit => unit[1] === 'Sarah Kerrigan'), 'Kerrigan is naturally rescued during startup');
    assert.equal(x.openbw_mission_countdown(), -1, 'The Trump Card has no countdown');
    for (const [producer, expansionUnit] of [['Barracks', 'Medic'], ['Starport', 'Valkyrie']]) {
      const building = human.find(unit => unit[1] === producer);
      assert.ok(building, `Original ${producer} for retail unit restrictions`);
      x.openbw_debug_select(Number(building[0]), 0);
      x.openbw_render(0);
      assert.equal(read(x.openbw_card()).split('\n').some(line => line.split('\t')[1] === expansionUnit), false, `${expansionUnit} must not appear in the original campaign production card`);
    }
    x.openbw_debug_select(0, 0);
    x.openbw_out_clear();
    console.log('The Trump Card initialization checks passed.');
  } else if (missionId === 'terran08') {
    assert.equal(mission.humanSlot, 0, 'Keep the original Big Push human slot');
    assert.equal(human.length, 22, 'Original fleet and naturally rescued Duke');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 4);
    assert.equal(human.filter(unit => unit[1] === 'Ghost').length, 2);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 4);
    assert.equal(human.filter(unit => unit[1] === 'Dropship').length, 2);
    const duke = human.find(unit => unit[1] === 'Norad II');
    assert.ok(duke, 'Duke is the original flying hero Battlecruiser');
    x.openbw_debug_select(Number(duke[0]), 0);
    x.openbw_render(0);
    assert.match(read(x.openbw_card()), /Yamato/);
    const buildings = human.filter(unit => ['Command Center', 'Barracks', 'Factory', 'Starport', 'Science Facility'].includes(unit[1]));
    assert.equal(buildings.length, 6, 'Original six in-transit buildings');
    for (const building of buildings) {
      x.openbw_debug_select(Number(building[0]), 0);
      x.openbw_render(0);
      assert.match(read(x.openbw_card()), /\tLand\t/, 'Authored airborne buildings expose native Land');
    }
    x.openbw_debug_select(0, 0);
    x.openbw_out_clear();
    assert.equal(x.openbw_mission_countdown(), -1, 'The Big Push has no survival countdown');
    console.log('The Big Push initialization checks passed.');
  } else if (missionId === 'terran09') {
    assert.equal(mission.humanSlot, 0, 'Keep the original New Gettysburg human slot');
    assert.equal(human.length, 18, 'Original Terran force and naturally rescued Kerrigan');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 6);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 2);
    assert.equal(human.filter(unit => unit[1] === 'Dropship').length, 1);
    assert.ok(human.some(unit => unit[1] === 'Sarah Kerrigan'), 'Kerrigan is naturally rescued at the original base');
    assert.ok(units.some(unit => unit[1] === 'Nexus' && unit[2] === '1'), 'Original Protoss bases remain intact');
    assert.ok(units.some(unit => unit[1] === 'Hive' && unit[2] === '3'), 'Original Zerg buildings remain intact');
    assert.equal(x.openbw_mission_countdown(), -1, 'New Gettysburg has no survival countdown');
    console.log('New Gettysburg initialization checks passed.');
  } else if (missionId === 'terran10') {
    assert.equal(mission.humanSlot, 1, 'Keep the original Hammer Falls human slot');
    assert.equal(human.length, 32, 'Original Terran army, two native tank turrets and naturally rescued Raynor');
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 16);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 4);
    assert.equal(human.filter(unit => unit[1] === 'Firebat').length, 2);
    assert.equal(human.filter(unit => unit[1].startsWith('Siege Tank')).length, 2, 'Original two tanks');
    assert.ok(human.some(unit => unit[1] === 'Jim Raynor'), 'Vulture Raynor is naturally rescued at the original base');
    assert.ok(units.some(unit => unit[1] === 'Ion Cannon' && unit[2] === '6'), 'Original Ion Cannon retains its enemy owner');
    assert.equal(x.openbw_mission_countdown(), -1, 'The Hammer Falls has no survival countdown');
    console.log('The Hammer Falls initialization checks passed.');
  } else if (missionId === 'zerg01') {
    assert.equal(mission.episode, 2);
    assert.equal(mission.race, 0, 'Original mission uses Zerg, not a Terran UI substitution');
    assert.equal(mission.humanSlot, 3, 'Preserve the original Zerg human slot');
    assert.equal(human.filter(unit => unit[1] === 'Drone').length, 2);
    assert.equal(human.filter(unit => unit[1] === 'Zergling').length, 12);
    assert.equal(human.filter(unit => unit[1] === 'Overlord').length, 1);
    assert.equal(human.filter(unit => unit[1] === 'Hatchery').length, 1);
    assert.ok(human.some(unit => unit[1] === 'Larva'), 'Original Hatchery supplies native Larva');
    assert.ok(human.some(unit => unit[1].includes('Beacon')), 'Original Zerg beacon remains present');
    assert.equal(x.openbw_mission_countdown(), -1, 'Among the Ruins has no survival countdown');
    console.log('Among the Ruins original Zerg initialization checks passed.');
  } else if (missionId === 'zerg02') {
    assert.equal(mission.episode, 2);
    assert.equal(mission.order, 2);
    assert.equal(mission.race, 0);
    assert.equal(mission.humanSlot, 3, 'Preserve the original Egression human slot');
    for (const [type, count] of [['Drone', 2], ['Hydralisk', 3], ['Mutalisk', 2], ['Overlord', 3], ['Hatchery', 2]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(human.some(unit => unit[1] === 'Larva'), 'Original Hatcheries supply native Larva');
    assert.ok(human.some(unit => unit[1].includes('Beacon')), 'Original standing Chrysalis remains present');
    assert.equal(units.filter(unit => unit[1] === 'Hunter Killer' && unit[2] === '0').length, 6, 'The six original Hunter Killers begin with rescue ownership');
    assert.equal(x.openbw_mission_countdown(), -1, 'Egression has no opening recovery countdown');
    console.log('Egression original Zerg initialization checks passed.');
  } else if (missionId === 'zerg03') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 2], ['Hydralisk', 4], ['Mutalisk', 4], ['Overlord', 3], ['Hatchery', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(human.filter(unit => unit[1] === 'Mature Crysalis').length, 1, 'Original mature Chrysalis and its native display label are preserved');
    assert.equal(x.openbw_mission_countdown(), -1, 'The New Dominion has no invented opening countdown');
    console.log('The New Dominion original Zerg initialization checks passed.');
  } else if (missionId === 'zerg04') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 3], ['Hydralisk', 4], ['Zergling', 6], ['Queen', 2], ['Overlord', 2], ['Hatchery', 1], ['Mature Crysalis', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(human.filter(unit => unit[1] === 'Infested Kerrigan').length, 0, 'Kerrigan must be created by the original hatch trigger');
    console.log('Agent of the Swarm original Zerg initialization checks passed.');
  } else if (missionId === 'zerg05') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    assert.equal(human.filter(unit => unit[1] === 'Infested Kerrigan').length, 1);
    assert.equal(human.filter(unit => unit[1] === 'Zergling').length, 6);
    assert.equal(human.filter(unit => unit[1] === 'Hunter Killer').length, 2, 'Native opening proximity rescues the two original Hunter Killers');
    assert.equal(x.openbw_mission_countdown(), -1, 'The Amerigo has no invented countdown');
    console.log('The Amerigo original Zerg initialization checks passed.');
  } else if (missionId === 'zerg06') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 4], ['Hydralisk', 4], ['Mutalisk', 2], ['Guardian', 2], ['Overlord', 3], ['Hatchery', 1], ['Infested Kerrigan', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Tassadar').length, 0, 'Tassadar must be created by the original challenge trigger');
    assert.equal(x.openbw_mission_countdown(), -1, 'The Dark Templar has no invented countdown');
    console.log('The Dark Templar original Zerg initialization checks passed.');
  } else if (missionId === 'zerg07') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    assert.equal(human.length, 20, 'The Culling starts with only its original mobile force');
    for (const [type, count] of [['Drone', 4], ['Hydralisk', 8], ['Mutalisk', 4], ['Overlord', 4], ['Hatchery', 0], ['Larva', 0], ['Infested Kerrigan', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(x.openbw_mission_countdown(), -1, 'The Culling has no invented visible countdown');
    console.log('The Culling original baseless Zerg initialization checks passed.');
  } else if (missionId === 'zerg08') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 2], ['Hydralisk', 6], ['Zergling', 9], ['Ultralisk', 2], ['Overlord', 5], ['Hatchery', 3], ['Nydus Canal', 4], ['Infested Kerrigan', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(x.openbw_mission_countdown(), -1, 'Eye for an Eye has no invented visible countdown');
    console.log('Eye for an Eye original Zerg bases, canals and force checks passed.');
  } else if (missionId === 'zerg09') {
    assert.equal(mission.episode, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 4], ['Hydralisk', 2], ['Zergling', 6], ['Overlord', 3], ['Hatchery', 1], ['Spawning Pool', 1], ['Evolution Chamber', 1], ['Sunken Colony', 1], ['Infested Kerrigan', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(human.some(unit => unit[1] === 'Larva'), 'Original Hatchery supplies native Larva');
    assert.ok(units.some(unit => unit[1].includes('Khaydarin') && unit[2] === '6'), 'Original formation retains its neutral owner');
    assert.equal(human.some(unit => unit[1] === 'Khaydarin Crystal'), false, 'The portable crystal must be created by the original completed-harvest trigger');
    assert.equal(x.openbw_mission_countdown(), -1, 'The harvest countdown cannot start before Drone contact');
    console.log('The Invasion of Aiur original Zerg base, force and neutral formation checks passed.');
  } else if (missionId === 'zerg10') {
    assert.equal(mission.episode, 2); assert.equal(mission.order, 10); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 3], ['Hydralisk', 3], ['Zergling', 6], ['Ultralisk', 1], ['Overlord', 4], ['Hatchery', 1], ['Creep Colony', 2], ['Infested Kerrigan', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(human.some(unit => unit[1] === 'Larva'), 'Original Hatchery supplies native Larva');
    assert.ok(units.some(unit => unit[1].includes('Temple') && unit[2] === '0'), 'Original Protoss Temple retains its Red owner');
    assert.equal(human.some(unit => unit[1] === 'Khaydarin Crystal'), false, 'The crystal must be created by the original credited Temple-kill trigger');
    assert.equal(x.openbw_mission_countdown(), -1, 'Full Circle has no invented countdown');
    console.log('Full Circle original Zerg base, force and Protoss Temple checks passed.');
  } else if (missionId === 'protoss01') {
    assert.equal(mission.episode, 3); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    assert.equal(human.length, 8, 'First Strike starts with only its original field army');
    for (const [type, count] of [['Zealot', 6], ['Dragoon', 2], ['Probe', 0], ['Nexus', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(units.some(unit => unit[1].includes('Fenix') && unit[2] === '2'), 'Original Fenix remains rescuable');
    assert.ok(units.some(unit => unit[1] === 'Nexus' && unit[2] === '1'), 'Original Antioch remains rescuable');
    assert.equal(x.openbw_mission_countdown(), -1, 'First Strike has no invented countdown');
    console.log('First Strike original Protoss army and rescue ownership checks passed.');
  } else if (missionId === 'protoss02') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 2); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Probe', 3], ['Zealot', 4], ['Dragoon', 2], ['Nexus', 1], ['Pylon', 2], ['Reaver', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.some(unit => unit[1].includes('Fenix')), false, 'Fenix must be created by the original countdown-expiry trigger');
    assert.ok(units.some(unit => unit[1].includes('Cerebrate') && unit[2] === '6'), 'Original Cerebrate retains its Zerg owner');
    console.log('Into the Flames original Protoss base, army and deferred Fenix checks passed.');
  } else if (missionId === 'protoss03') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 3); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Probe', 4], ['Zealot', 4], ['Dragoon', 3], ['Scout', 3], ['Nexus', 1], ['Pylon', 3]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.some(unit => unit[1].includes('Fenix')), false, 'Higher Ground has no invented Fenix actor or survival condition');
    assert.equal(x.openbw_mission_countdown(), -1, 'Higher Ground has no invented countdown');
    console.log('Higher Ground original Protoss ground/air force and both-colony checks passed.');
  } else if (missionId === 'protoss04') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 4); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Zealot', 4], ['Dragoon', 4], ['High Templar', 1], ['Nexus', 0], ['Probe', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(units.some(unit => unit[1] === 'Tassadar' && unit[2] === '2'), 'Original Tassadar remains rescuable');
    assert.ok(units.some(unit => unit[1] === 'Nexus' && unit[2] === '1'), 'Original base remains rescuable');
    assert.equal(x.openbw_mission_countdown(), -1, 'The Hunt for Tassadar has no invented countdown');
    console.log('The Hunt for Tassadar original army and rescue ownership checks passed.');
  } else if (missionId === 'protoss05') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 5); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Probe', 4], ['Zealot', 4], ['Dragoon', 3], ['Shuttle', 1], ['Nexus', 1], ['Pylon', 3], ['Gateway', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Tassadar').length, 1, 'Keep the single original naturally rescuable Tassadar');
    assert.equal(units.some(unit => unit[1] === 'Wraith'), false, 'Duke reinforcements must wait for an original confrontation gate');
    assert.equal(x.openbw_mission_countdown(), -1, 'Choosing Sides has no invented countdown');
    console.log('Choosing Sides original base, Shuttle, force and gated Terran confrontation checks passed.');
  } else if (missionId === 'protoss06') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 6); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Zealot', 2], ['Probe', 0], ['Nexus', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Tassadar').length, 1, 'Keep the single original naturally rescuable Tassadar');
    assert.equal(units.filter(unit => unit[1] === 'Zeratul' && unit[2] === '2').length, 1, 'Original Zeratul remains rescuable in the installation');
    assert.equal(units.filter(unit => unit[2] === '5' && !unit[1].includes('Beacon')).length, 8, 'Keep all eight original classic Dark Templars under rescue ownership');
    assert.equal(x.openbw_mission_countdown(), -1, 'Into the Darkness has no invented countdown');
    console.log('Into the Darkness original indoor force and rescue ownership checks passed.');
  } else if (missionId === 'protoss07') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 7); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Probe', 2], ['Zealot', 8], ['Dragoon', 4], ['Scout', 1], ['Observer', 1], ['Nexus', 1], ['Pylon', 10]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    for (const hero of ['Fenix', 'Tassadar', 'Zeratul']) assert.equal(units.filter(unit => unit[1].includes(hero)).length, 1, 'Keep each single original Homeland hero');
    assert.equal(units.filter(unit => unit[1] === 'Nexus' && unit[2] === '0').length, 2, 'Original Conclave force keeps both Nexuses');
    assert.equal(units.filter(unit => unit[1] === 'Nexus' && unit[2] === '4').length, 1, 'Original shrine force keeps its Nexus');
    assert.equal(x.openbw_mission_countdown(), -1, 'Homeland has no invented countdown');
    console.log('Homeland original full base, heroes and Conclave Nexus checks passed.');
  } else if (missionId === 'protoss08') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 8); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Probe', 4], ['Zealot', 4], ['Dragoon', 3], ['Carrier', 1], ['Nexus', 1], ['Pylon', 3]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(units.some(unit => unit[1].includes('Hyperion')), 'Keep the original rescuable Raynor Battlecruiser');
    assert.ok(units.some(unit => unit[1].includes('Stasis') && unit[2] === '0'), 'Keep the original enemy Stasis Cell');
    assert.equal(units.some(unit => unit[1].includes('Interceptor')), false, 'The original Carrier starts without invented Interceptors');
    assert.equal(units.some(unit => unit[1] === 'Tassadar'), false, 'Tassadar must be created by the original prison-destruction ending');
    assert.equal(x.openbw_mission_countdown(), -1, 'The Trial of Tassadar has no invented countdown');
    console.log('The Trial of Tassadar original base, empty Carrier, Raynor and Stasis Cell checks passed.');
  } else if (missionId === 'protoss09') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 9); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 7);
    for (const [type, count] of [['Probe', 4], ['Zealot', 6], ['Dragoon', 2], ['Arbiter', 1], ['Nexus', 0], ['Pylon', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    for (const hero of ['Fenix', 'Zeratul']) assert.equal(units.filter(unit => unit[1].includes(hero)).length, 1, 'Keep each single original Shadow Hunters hero');
    for (const owner of ['5', '6']) assert.equal(units.filter(unit => unit[1] === 'Cerebrate' && unit[2] === owner).length, 1, 'Keep each original Cerebrate with its authored owner');
    assert.equal(x.openbw_mission_countdown(), -1, 'Shadow Hunters has no invented countdown');
    console.log('Shadow Hunters original mobile force, heroes and both Cerebrate checks passed.');
  } else if (missionId === 'protoss10') {
    assert.equal(mission.episode, 3); assert.equal(mission.order, 10); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1, 'The final mission uses original human slot one, not the earlier Protoss slot seven');
    for (const [type, count] of [['Probe', 4], ['Nexus', 1], ['Pylon', 2], ['Photon Cannon', 2], ['SCV', 0], ['Command Center', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.ok(units.some(unit => unit[1].includes('Gantrithor')) && units.some(unit => unit[1] === 'Zeratul'), 'Keep the original Gantrithor and Zeratul without substitutes');
    assert.ok(units.some(unit => unit[1].includes('Overmind') && unit[2] === '3'), 'Keep the original Overmind with its authored owner');
    assert.equal(units.some(unit => unit[1].includes('Hyperion')), false, 'Raynor and the Terran force must come from the original setup trigger');
    assert.equal(x.openbw_mission_countdown(), -1, 'Eye of the Storm has no invented countdown');
    console.log('Eye of the Storm original slot-1 Protoss start and deferred Terran setup checks passed.');
  } else if (missionId === 'bwprotoss01') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 1); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 2);
    for (const [type, count] of [['Zeratul', 1], ['Zealot', 6], ['Dragoon', 3], ['Nexus', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count, 'Preserve the original Zeratul and native opening rescues without a melee base');
    assert.ok(units.some(unit => unit[1] === 'Dragoon' && unit[2] === '7'), 'Keep the original rescuable Protoss force');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss02') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 2); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 5);
    for (const [type, count] of [['Probe', 4], ['Zealot', 4], ['Nexus', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Dark Templar' && unit[2] === '1').length, 4, 'Retain the four original allied expansion Dark Templars');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss03') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 3); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Probe', 5], ['Dark Templar', 2], ['Nexus', 1], ['Gateway', 1], ['Templar Archives', 1], ['Pylon', 3]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    for (const owner of ['3', '4']) assert.equal(units.filter(unit => unit[1] === 'Cerebrate' && unit[2] === owner).length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss04') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 4); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Probe', 4], ['Nexus', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count, 'Create only the original Protoss start at its authored start location');
    assert.equal(units.filter(unit => unit[1] === 'Shuttle' && unit[2] === '2').length, 3, 'Retain the original rescue-owned Shuttles');
    assert.equal(units.filter(unit => unit[1].includes('Uraj') && unit[2] === '6').length, 1, 'Retain the original Uraj crystal owner');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss05') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 5); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Observer', 3], ['Shuttle', 2], ['Scout', 3], ['Zealot', 4], ['Dragoon', 2]]) assert.equal(human.filter(unit => unit[1] === type).length, count, 'Preserve the original baseless Protoss force');
    assert.equal(human.filter(unit => unit[1] === 'Nexus' || unit[1] === 'Probe').length, 0, 'Do not invent a Protoss base or workers');
    assert.equal(units.filter(unit => unit[1] === 'Artanis' && unit[2] === '1').length, 1, 'Keep the original naturally rescued Artanis');
    assert.equal(units.filter(unit => unit[1].includes('Power Generator') && unit[2] === '7').length, 5, 'Keep all five powered generators');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss06') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 6); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Probe', 4], ['Dark Templar', 2], ['Zealot', 3], ['Dragoon', 3], ['Observer', 3], ['Nexus', 1], ['Pylon', 4], ['Gateway', 1], ['Drone', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Overmind' && unit[2] === '4').length, 1);
    assert.equal(units.filter(unit => unit[1].includes('Khalis') && unit[2] === '0').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss07') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 7); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Probe', 7], ['Dark Templar', 8], ['Dark Archon', 2], ['Dragoon', 4], ['Nexus', 1], ['Pylon', 7], ['Gateway', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Tassadar' && unit[2] === '7').length, 3, 'Preserve all three original Tassadar-type Aldaris actors');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwprotoss08') {
    assert.equal(mission.episode, 4); assert.equal(mission.order, 8); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    for (const [type, count] of [['Probe', 8], ['Nexus', 2], ['Zealot', 4], ['Dragoon', 6], ['Gateway', 2], ['Zeratul', 1], ['Artanis', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1].includes("Xel'Naga Temple") && unit[2] === '6').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1, 'The original timer starts only after both heroes enter the temple');
  } else if (missionId === 'bwterran01') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 1); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 5);
    for (const [type, count] of [['SCV', 4], ['Marine', 3], ['Siege Tank', 2], ['Command Center', 1], ['Supply Depot', 2], ['Barracks', 1], ['Factory', 1], ['Machine Shop', 1]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1].includes('Duran') && unit[2] === '2').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran02') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 2); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 6);
    assert.deepEqual(human.map(unit => unit[1]), ['Map Revealer'], 'Only the original revealer precedes the source Dropship delivery');
    assert.equal(units.filter(unit => unit[1] === 'Dropship' && unit[2] === '2').length, 3);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran03') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 3); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 6);
    assert.deepEqual(human.map(unit => unit[1]), ['Map Revealer']);
    for (const owner of ['0', '3', '4', '5']) assert.equal(units.filter(unit => unit[1] === 'Hive' && unit[2] === owner).length, 1);
    assert.equal(units.filter(unit => unit[1] === 'Command Center' && unit[2] === '1').length, 1);
    assert.equal(units.filter(unit => unit[1].includes('Duran')).length, 0, 'Duran comes from the original Dropship arrival');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran04') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 4); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 6);
    for (const [type, count] of [['SCV', 4], ['Marine', 4], ['Wraith', 2], ['Siege Tank', 1], ['Command Center', 1], ['Barracks', 1], ['Factory', 1], ['Academy', 1], ['Supply Depot', 3]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Physics Lab' && unit[2] === '0').length, 4);
    assert.equal(units.filter(unit => unit[1] === 'Nuclear Silo' && unit[2] === '1').length, 6);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg10') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 10); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Hive', 1], ['Hatchery', 2], ['Drone', 5], ['Hydralisk', 4], ['Zergling', 6], ['Overlord', 3]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(human.filter(unit => unit[1].includes('Kerrigan')).length, 0, 'The source does not place the Never-gated prototype Kerrigan');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzergbonus') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 9); assert.equal(mission.race, 2); assert.equal(mission.humanSlot, 1);
    assert.deepEqual(human.map(unit => unit[1]), ['Map Revealer'], 'Only the original revealer precedes the source Arbiter arrival');
    assert.equal(units.filter(unit => unit[1] === 'Arbiter' && unit[2] === '2').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg09') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 9); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Hive', 1], ['Hatchery', 1], ['Drone', 8], ['Hydralisk', 5], ['Zergling', 8], ['Overlord', 5], ['Lurker', 2], ['Ultralisk', 1], ['Guardian', 2]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg08') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 8); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Hatchery', 1], ['Lair', 1], ['Drone', 4], ['Hydralisk', 3], ['Zergling', 4], ['Overlord', 4], ['Mutalisk', 3], ['Devourer', 2]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    for (const [type, count] of [['Gateway', 2], ['Pylon', 2], ['Templar Archives', 1], ['Dark Templar', 2]]) assert.equal(units.filter(unit => unit[1] === type && ['1', '3'].includes(unit[2])).length, count, 'Retain the complete original rescue-owned Protoss base');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg07') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 7); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Hatchery', 2], ['Drone', 4], ['Hydralisk', 4], ['Zergling', 6], ['Overlord', 2]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1].includes('Duran') && ['2', '3'].includes(unit[2])).length, 1, 'Keep the same original Infested Duran across initial native rescue processing');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg06') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 6); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Hatchery', 5], ['Lair', 1], ['Drone', 0], ['Zergling', 18], ['Hydralisk', 10], ['Overlord', 10]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Civilian' && unit[2] === '6').length, 30, 'Retain the original UED scientist cohort');
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg05') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 5); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    assert.deepEqual(human.map(unit => unit[1]), ['Map Revealer', 'Map Revealer']);
    assert.equal(units.filter(unit => unit[1] === 'Lurker' && unit[2] === '4').length, 3);
    assert.equal(units.filter(unit => unit[1] === 'Hatchery' && unit[2] === '5').length, 2);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId.startsWith('bwzerg04')) {
    const infested = missionId.charCodeAt(8) - 'a'.charCodeAt(0);
    assert.equal(mission.id, 'bwzerg04'); assert.equal(mission.episode, 6); assert.equal(mission.order, 4); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    assert.equal(mission.variant, `Zerg04${missionId.at(-1)}.scx`);
    for (const [type, count] of [['Hatchery', 4], ['Drone', 6], ['Hydralisk', 4], ['Ultralisk', 2], ['Overlord', 5], ['Infested Command Center', infested], ['Infested Terran', infested]]) assert.equal(human.filter(unit => unit[1] === type).length, count, `Preserve original Liberation ${type} count`);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg03') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 3); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    for (const [type, count] of [['Drone', 8], ['Zergling', 7], ['Hydralisk', 5], ['Ultralisk', 2], ['Overlord', 4], ['Queen', 1], ['Hatchery', 0]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1].includes('Fenix') && ['2', '3'].includes(unit[2])).length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg02') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 2); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    assert.deepEqual(human.map(unit => unit[1]), ['Map Revealer']);
    assert.equal(units.filter(unit => unit[1] === 'Drone' && unit[2] === '5').length, 2);
    assert.equal(units.filter(unit => unit[1].includes('Disrupter') && unit[2] === '7').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwzerg01') {
    assert.equal(mission.episode, 6); assert.equal(mission.order, 1); assert.equal(mission.race, 0); assert.equal(mission.humanSlot, 3);
    assert.equal(human.filter(unit => unit[1] === 'Zergling').length, 2);
    assert.equal(units.filter(unit => unit[1] === 'Hunter Killer' && ['0', '3'].includes(unit[2])).length, 6);
    assert.equal(units.filter(unit => unit[1] === 'Hive' && unit[2] === '1').length, 7);
    assert.equal(human.filter(unit => ['Hatchery', 'Lair', 'Hive', 'Drone'].includes(unit[1])).length, 0);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran08') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 8); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 6);
    for (const [type, count] of [['Marine', 13], ['SCV', 4], ['Medic', 2], ['Command Center', 1], ['Barracks', 1], ['Supply Depot', 4], ['Bunker', 3], ['Missile Turret', 8]]) assert.equal(human.filter(unit => unit[1] === type).length, count, `Preserve original finale ${type} count`);
    assert.equal(units.filter(unit => unit[1] === 'Overmind' && unit[2] === '7').length, 1);
    assert.equal(units.filter(unit => unit[1].includes('Beacon') && unit[2] === '7').length, 4);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran07') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 7); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 2);
    assert.equal(human.length, 0, 'The human watches the original allied entrance fight before Duran arrives');
    assert.equal(units.filter(unit => unit[1] === 'Marine' && unit[2] === '6').length, 9);
    assert.equal(units.filter(unit => unit[1].includes('Stukov') && unit[2] === '7').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran06') {
    assert.equal(mission.episode, 5); assert.equal(mission.order, 6); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 6);
    assert.equal(human.length, 1); assert.ok(human[0][1].includes('Revealer'), 'The original opening starts with a map revealer and no generic base');
    assert.equal(units.filter(unit => unit[1] === 'Valkyrie' && unit[2] === '2').length, 7);
    assert.equal(units.filter(unit => unit[1] === 'Command Center' && unit[2] === '7').length, 1);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else if (missionId === 'bwterran05a' || missionId === 'bwterran05b') {
    const ground = missionId === 'bwterran05a';
    assert.equal(mission.id, 'bwterran05'); assert.equal(mission.episode, 5); assert.equal(mission.order, 5); assert.equal(mission.race, 1); assert.equal(mission.humanSlot, 6);
    assert.equal(mission.variant, ground ? 'Terran05a.scx' : 'Terran05b.scx');
    for (const [type, count] of [['SCV', ground ? 2 : 4], ['Marine', 1], ['Command Center', 1], ['Barracks', 1], ['Supply Depot', ground ? 31 : 4], ['Missile Turret', ground ? 4 : 9]]) assert.equal(human.filter(unit => unit[1] === type).length, count);
    assert.equal(units.filter(unit => unit[1] === 'Command Center' && unit[2] === '7').length, 1, 'Preserve the original Palace target');
    assert.equal(units.filter(unit => unit[1] === (ground ? 'Nuclear Silo' : 'Battlecruiser') && unit[2] === '0').length, ground ? 19 : 8);
    assert.equal(x.openbw_mission_countdown(), -1);
  } else {
    assert.equal(units.length, 36, 'Expected 36 non-neutral actors, without melee starts');
    assert.equal(human.length, 12);
    assert.equal(human.filter(unit => unit[1] === 'Marine').length, 5);
    assert.equal(human.filter(unit => unit[1] === 'SCV').length, 5);
    assert.equal(units.filter(unit => Number(unit[2]) === 2).length, 1, 'Raynor must begin with rescue ownership');
    assert.equal(units.filter(unit => Number(unit[2]) === 4).length, 23, 'Preserve the placed Zerglings');
  }
  assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 0, 'No injected melee minerals');
  console.log('Campaign initialization checks passed.');
  const capabilities = new Set(read(x.openbw_campaign_capabilities()).trim().split('\n'));
  for (const required of mission.requirements) assert.ok(capabilities.has(required), `Missing runtime capability ${required}`);
  const briefing = read(x.openbw_mission_briefing()).trim().split('\n').map(line => line.split('\t').map(Number));
  assert.deepEqual([...new Set(briefing.map(action => action[0]))].sort((left, right) => left - right), missionId === 'tutorial' ? [1, 3, 4, 5, 6, 8, 9] : ['zerg05', 'protoss06'].includes(missionId) ? [3, 4, 5, 6, 8] : ['terran02', 'protoss08', 'bwprotoss05'].includes(missionId) ? [1, 2, 3, 4, 5, 6, 8] : ['terran06', 'terran07', 'terran08', 'terran10'].includes(missionId) ? [1, 3, 4, 5, 6, 7, 8] : [1, 3, 4, 5, 6, 8]);
  if (missionId === 'tutorial') assert.equal(briefing[0][0], 9, 'The original first briefing action enables Skip Tutorial before any timed speech');
  const transmissionTime = (base, adjustment, modifier) => modifier === 7 ? adjustment : modifier === 8 ? base + adjustment : Math.max(0, base - adjustment);
  for (const action of briefing.filter(action => action[0] === 8)) assert.equal(x.openbw_mission_transmission_time(action[3], action[5], action[6]), transmissionTime(action[3], action[5], action[6]), 'Original briefing uses its stored duration and modifier');
  const beforeBriefing = x.openbw_frame();
  x.openbw_step();
  assert.equal(x.openbw_frame(), beforeBriefing, 'Briefing cannot advance the world');
  x.openbw_mission_begin();
  for (let frame = 0; frame < 4; frame++) x.openbw_step();
  if (['terran01', 'tutorial', 'bwzerg05'].includes(missionId)) {
    const checksum = x.openbw_checksum();
    const progress = objectiveProgress(x, missionId, x.openbw_mission_objective_id(), 3);
    if (missionId === 'terran01') {
      assert.deepEqual(progress, [{count: 0, total: 1}, {count: 0, total: 1}, {count: 5, total: 10}]);
      assert.equal(x.openbw_mission_goal(0, 0, 0), -1, 'Defeat conditions cannot mark an objective complete');
    } else if (missionId === 'tutorial') {
      assert.deepEqual(progress, [{count: 1, total: 3}, {count: 0, total: 1}, {count: 0, total: 100}]);
    } else {
      assert.deepEqual(progress.slice(1), [null, null], 'Do not claim victory over unspawned heroes');
    }
    assert.equal(x.openbw_checksum(), checksum, 'Reading goal progress leaves the simulation unchanged');
  }
  assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), {tutorial: 150, terran01: 40, terran02: 200, terran03: 100, terran04: 0, terran05: 300, terran06: 75, terran07: 170, terran08: 250, terran09: 250, terran10: 500, zerg01: 200, zerg02: 300, zerg03: 150, zerg04: 250, zerg05: 0, zerg06: 250, zerg07: 800, zerg08: 350, zerg09: 750, zerg10: 1000, protoss01: 400, protoss02: 170, protoss03: 300, protoss04: 0, protoss05: 150, protoss06: 0, protoss07: 2500, protoss08: 70, protoss09: 1000, protoss10: 100, bwprotoss01: 0, bwprotoss02: 600, bwprotoss03: 250, bwprotoss04: 200, bwprotoss05: 0, bwprotoss06: 800, bwprotoss07: 200, bwprotoss08: 1000, bwterran01: 250, bwterran02: 0, bwterran03: 500, bwterran04: 200, bwterran05a: 150, bwterran05b: 250, bwterran06: 0, bwterran07: 0, bwterran08: 1500, bwzerg01: 0, bwzerg02: 0, bwzerg03: 750, bwzerg04: 10000, bwzerg05: 300, bwzerg06: 800, bwzerg07: 300, bwzerg08: 150, bwzerg09: 300, bwzergbonus: 0, bwzerg10: 500}[missionId.startsWith('bwzerg04') ? 'bwzerg04' : missionId], 'Preserve original mission minerals');
  if (missionId === 'bwterran05a' || missionId === 'bwterran05b') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), missionId.endsWith('a') ? 100 : 150, 'Preserve original variant gas');
  if (missionId === 'bwterran04') {
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 150, 'Korhal grants its original 150 gas');
    assert.equal(read(x.openbw_mission_string(x.openbw_mission_next_scenario())), 'Terran05a.scx', 'Keep the original default next-scenario choice during normal play');
  }
  if (missionId === 'bwterran03') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 100, 'Tarsonis grants its original hundred gas');
  if (missionId === 'bwterran01') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'UED First Strike starts without gas');
  if (missionId === 'bwprotoss08') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 1000, 'Countdown grants the original thousand gas');
  if (missionId === 'bwprotoss06') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 400, 'Return to Char grants the original four hundred gas');
  if (missionId === 'bwprotoss07') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 150, 'The Insurgent grants the original one hundred fifty gas');
  if (missionId === 'bwprotoss03') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 75, 'The original expansion base grants exactly seventy-five gas');
  if (missionId === 'protoss10') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 100, 'Original Eye of the Storm grants only 100 gas');
  if (missionId === 'protoss09') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 1000, 'Original Shadow Hunters grants 1000 gas');
  if (missionId === 'protoss08') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'Original Trial of Tassadar starts without gas');
  if (missionId === 'protoss07') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 2500, 'Original Homeland grants 2500 gas');
  if (missionId === 'protoss06') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'Original Into the Darkness has no injected gas');
  if (missionId === 'protoss05') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'Original Choosing Sides starts without gas');
  if (missionId === 'protoss04') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'Original mission-4 gas remains zero before rescue');
  if (missionId === 'protoss03') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 100, 'Original Higher Ground trigger grants 100 gas');
  if (missionId === 'protoss02') {
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'Original Into the Flames starts without gas');
    assert.equal(x.openbw_mission_countdown(), 900, 'Preserve the original fifteen-minute arrival countdown');
  }
  if (missionId === 'protoss01') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 100, 'Original First Strike trigger grants 100 gas');
  if (missionId === 'zerg10') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 1000, 'Original Full Circle trigger grants 1000 gas');
  if (missionId === 'zerg09') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 750, 'Original Invasion of Aiur trigger grants 750 gas');
  if (missionId === 'zerg08') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 350, 'Original Eye for an Eye trigger grants 350 gas');
  if (missionId === 'zerg07') {
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 200, 'Original Culling trigger grants 200 gas');
    const army = human.filter(unit => ['Hydralisk', 'Mutalisk'].includes(unit[1]));
    army.forEach((unit, index) => x.openbw_debug_select(Number(unit[0]), index ? 1 : 0));
    x.openbw_render(0); x.openbw_out_clear(); x.openbw_key(1, 104, 0); x.openbw_key(0, 104, 0); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Holding the original army uses normal synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
  }
  if (missionId === 'zerg06') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 250, 'Original Dark Templar trigger grants 250 gas');
  if (missionId === 'zerg04') {
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 250, 'Original Agent of the Swarm trigger grants 250 gas');
    assert.equal(x.openbw_mission_countdown(), 600, 'Original ten-minute hatch countdown');
  }
  if (missionId === 'zerg03') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 50, 'Original New Dominion trigger grants fifty gas');
  if (missionId === 'terran08') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 100, 'Original Big Push trigger grants 100 gas');
  if (missionId === 'terran09') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 150, 'Original New Gettysburg trigger grants 150 gas');
  if (missionId === 'terran10') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 150, 'Original Hammer Falls trigger grants 150 gas');
  if (missionId === 'terran03') assert.equal(x.openbw_mission_countdown(), 1800, 'Original thirty-minute countdown');
  if (missionId === 'terran02') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 200, 'Original Backwater trigger grants gas');
  if (missionId === 'terran05') assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 300, 'Original Revolution trigger grants gas');
  const events = [];
  const consume = () => {
    const text = read(x.openbw_mission_events()).trim();
    if (!text) return;
    const batch = text.split('\n').map(line => line.split('\t').map(Number));
    for (const event of batch) {
      assert.equal(event[0], 1, 'Fresh-session event generation');
      assert.equal(event[2], mission.humanSlot);
      assert.equal(event[1], events.length + 1, 'Ordered, nonduplicated mission events');
      events.push(event);
    }
    x.openbw_mission_ack(batch.at(-1)[1]);
    assert.equal(read(x.openbw_mission_events()), '', 'Acknowledged events must not replay');
  };
  consume();
  for (let tick = 0; tick < 1200; tick++) {
    x.openbw_step();
    if (tick % 16 === 0) {
      x.openbw_render(tick * 42);
      consume();
      x.openbw_render(tick * 42 + 1);
      assert.equal(read(x.openbw_mission_events()), '', 'Extra rendering cannot create dialogue');
    }
  }
  if (missionId === 'bwterran03') {
    const ready = () => read(x.openbw_mission_leaderboard()).length > 0 && read(x.openbw_debug_units()).split('\n').some(line => { const unit = line.split('\t'); return unit[1].includes('Duran') && Number(unit[2]) === mission.humanSlot; });
    for (let tick = 0; tick < 1800 && !ready(); tick++) { x.openbw_step(); if (tick % 16 === 0) { x.openbw_render(tick * 42); consume(); } }
    assert.ok(ready(), 'The original timed explanation and natural Duran rescue complete before recording production');
  }
  if (missionId === 'bwterran06') {
    const ready = () => read(x.openbw_debug_units()).split('\n').filter(line => { const unit = line.split('\t'); return unit[1] === 'Science Vessel' && Number(unit[2]) === mission.humanSlot; }).length === 2;
    for (let tick = 0; tick < 8000 && !ready(); tick++) { x.openbw_step(); if (tick % 16 === 0) { x.openbw_render(tick * 42); consume(); } }
    assert.ok(ready(), 'The original flying-base and troop delivery finishes before normal paid production');
  }
  if (missionId === 'bwterran07') {
    const ready = () => read(x.openbw_debug_units()).split('\n').filter(Boolean).some(line => { const unit = line.split('\t'); return unit[1].includes('Duran') && Number(unit[2]) === mission.humanSlot; });
    for (let tick = 0; tick < 4000 && !ready(); tick++) { x.openbw_step(); if (tick % 16 === 0) { x.openbw_render(tick * 42); consume(); } }
    assert.ok(ready(), 'The original allied entrance fight creates Duran before recording a normal command');
  }
  if (missionId === 'bwzerg02') {
    const ready = () => read(x.openbw_debug_units()).split('\n').filter(Boolean).some(line => { const unit = line.split('\t'); return unit[1] === 'SCV' && Number(unit[2]) === mission.humanSlot; });
    for (let tick = 0; tick < 10000 && !ready(); tick++) { x.openbw_step(); if (tick % 16 === 0) { x.openbw_render(tick * 42); consume(); } }
    assert.ok(ready(), 'The original Terran battle and SCV delivery complete before recording normal commands');
  }
  if (missionId === 'bwzerg05') {
    const ready = () => read(x.openbw_debug_units()).split('\n').filter(Boolean).filter(line => { const unit = line.split('\t'); return unit[1] === 'Hatchery' && Number(unit[2]) === mission.humanSlot; }).length === 2;
    for (let tick = 0; tick < 6000 && !ready(); tick++) { x.openbw_step(); if (tick % 16 === 0) { x.openbw_render(tick * 42); consume(); } }
    assert.ok(ready() && x.openbw_mission_countdown() > 0 && x.openbw_mission_countdown() <= 360, 'The unprotected original Lurker ambush transfers the base and starts the source grace-period timer');
  }
  consume();
  if (missionId === 'terran03') {
    assert.ok(events.some(event => event[3] === 28), 'Original minimap pings are ordered presentation events');
    assert.ok(x.openbw_mission_countdown() < 1800 && x.openbw_mission_countdown() > 1700, 'Countdown follows native world ticks');
  }
  assert.ok(events.some(event => event[3] === 12), 'Original objectives must be emitted');
  assert.ok(read(x.openbw_mission_objectives()).length > 0, 'Objectives persist after event acknowledgement');
  const dialogue = events.filter(event => event[3] === 7);
  const conditionalOpening = missionId.startsWith('bwzerg04');
  const noOpeningDialogue = ['terran04', 'terran05', 'terran06', 'terran08', 'zerg02', 'zerg03', 'zerg07', 'zerg08', 'zerg09', 'zerg10', 'protoss01', 'protoss02', 'protoss03', 'protoss04', 'protoss05', 'protoss06', 'protoss08', 'protoss09', 'bwprotoss01', 'bwprotoss02', 'bwprotoss05', 'bwterran04', 'bwterran05b', 'bwzerg01', 'bwzerg06', 'bwzerg07', 'bwzerg08', 'bwzerg09', 'bwzerg10'].includes(missionId);
  if (conditionalOpening) {
    const audit = auditScenario(readPlainMissionPack(readFileSync(`web/data/campaign/${missionId}.mpq`))('staredit/scenario.chk'));
    const killTrigger = audit.gameplay.records.find(record => record.conditions.some(condition => condition.type === 5 && condition.unit === 39));
    const transmission = killTrigger.actions.find(action => action.type === 7);
    assert.ok(dialogue.length <= 1 && dialogue.every(event => event[5] === transmission.text), 'Liberation dialogue remains conditional on its original Ultralisk-kill trigger, including variant-specific early combat');
  } else if (noOpeningDialogue) assert.equal(dialogue.length, 0, 'Original mission supplies no idle-start transmission; none is invented');
  else assert.ok(dialogue.length > 0, 'Original elapsed-time trigger must emit a transmission');
  for (const event of dialogue) {
    assert.equal(x.openbw_mission_transmission_time(event[7], event[10], event[8]), transmissionTime(event[7], event[10], event[8]), 'Original gameplay transmission uses its stored duration and modifier');
  }
  const soundIndices = noOpeningDialogue || conditionalOpening && !dialogue.length ? briefing.filter(action => action[0] === 8).map(action => action[2]) : dialogue.map(event => event[6]);
  if (missionId === 'bwterran05b') {
    const openingSounds = events.filter(event => event[3] === 8);
    assert.ok(openingSounds.length >= 4, 'Birds of War preserves its original elapsed-time Play WAV opening');
    soundIndices.push(...openingSounds.map(event => event[6]));
  }
  assert.ok(soundIndices.length > 0, 'Original mission supplies narration audio');
  for (const soundIndex of soundIndices) {
    const path = read(x.openbw_mission_string(soundIndex)).replaceAll('\\', '/').toLowerCase();
    const expected = mission.files.find(file => file.path === path);
    assert.ok(expected?.audio, 'Transmission audio must be in the validated pack');
    assert.equal(x.openbw_mission_sound_duration(soundIndex), expected.audio.durationMs);
    x.openbw_mission_play_sound(soundIndex, 63);
    assert.equal(missionSoundLoads.at(-1).size, expected.bytes, 'Actual mission WAV must reach native_sound::load_wav');
    const loads = missionSoundLoads.length;
    x.openbw_mission_play_sound(soundIndex, 63);
    assert.equal(missionSoundLoads.length, loads, 'Mission sound handles are reused');
  }
  assert.equal(x.openbw_outcome(), 0, 'Idle original state must not invent a mission outcome');
  if (missionId === 'tutorial') {
    const center = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === 'Command Center' && unit[2] === '1');
    assert.ok(center);
    x.openbw_debug_select(Number(center[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const scv = read(x.openbw_card()).split('\n').map(line => line.split('\t')).find(row => row[1] === 'SCV');
    assert.ok(scv?.[0]);
    x.openbw_key(1, scv[0].charCodeAt(0), 0); x.openbw_key(0, scv[0].charCodeAt(0), 0); x.openbw_render(0);
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(bytes.length > 0, 'Original tutorial SCV training uses normal synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(mission.humanSlot, bytes.length); x.openbw_out_clear();
    for (let tick = 0; tick < 24; tick++) x.openbw_step();
    assert.deepEqual(read(x.openbw_resources()).split('\t').slice(0, 2).map(Number), [100, 0]);
    const [progress, queued] = read(x.openbw_status()).split('\t');
    assert.equal(queued, 'SCV'); assert.ok(Number(progress) > 0 && Number(progress) < 100);
    assert.equal(x.openbw_mission_countdown(), -1);
  }
  if (missionId === 'bwzergbonus') {
    const current = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
    for (const [type, count] of [['Zeratul', 1], ['Dragoon', 2], ['Dark Archon', 4]]) assert.equal(current().filter(unit => unit[1] === type && unit[2] === '1').length, count, 'The original opening creates and rescues the exact baseless investigation squad');
    const hero = current().find(unit => unit[1] === 'Zeratul' && unit[2] === '1');
    assert.ok(hero);
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const cameraX = Math.max(0, Number(hero[3]) - 320), cameraY = Math.max(0, Number(hero[4]) - 320);
    x.openbw_pan(cameraX - Number(camera[1]), cameraY - Number(camera[2]));
    x.openbw_debug_select(Number(hero[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 109, 0); x.openbw_key(0, 109, 0); x.openbw_render(0);
    const targetX = Number(hero[3]) + 256 - cameraX, targetY = Number(hero[4]) - cameraY;
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
    const movement = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(movement.length > 0, 'The original rescued Zeratul accepts normal synchronized movement input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(movement.length), movement.length).set(movement);
    x.openbw_apply(mission.humanSlot, movement.length); x.openbw_out_clear();
    for (let tick = 0; tick < 24; tick++) x.openbw_step();
    const moved = current().find(unit => unit[0] === hero[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(hero[3]), Number(moved[4]) - Number(hero[4])) > 8, 'The same original Zeratul moves through native terrain pathing before recovery');
    assert.deepEqual(read(x.openbw_resources()).split('\t').slice(0, 2).map(Number), [0, 0]);
    assert.equal(read(x.openbw_mission_string(x.openbw_mission_next_scenario())), 'Zerg10.scx');
  }
  if (missionId.startsWith('bwzerg04') || ['bwzerg05', 'bwzerg06', 'bwzerg07', 'bwzerg09', 'bwzerg10'].includes(missionId)) {
    const liberation = missionId.startsWith('bwzerg04');
    const larva = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === 'Larva' && Number(unit[2]) === mission.humanSlot);
    assert.ok(larva);
    x.openbw_debug_select(Number(larva[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 100, 0); x.openbw_key(0, 100, 0); x.openbw_render(0);
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(bytes.length > 0, 'An original Zerg Larva accepts normal synchronized paid Drone production');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(mission.humanSlot, bytes.length); x.openbw_out_clear();
    for (let tick = 0; tick < 24; tick++) x.openbw_step();
    assert.deepEqual(read(x.openbw_resources()).split('\t').slice(0, 2).map(Number), liberation ? [9950, 500] : {bwzerg05: [250, 75], bwzerg06: [750, 300], bwzerg07: [250, 100], bwzerg09: [250, 200], bwzerg10: [450, 200]}[missionId]);
    const [progress, queued] = read(x.openbw_status()).split('\t');
    assert.equal(queued, 'Drone'); assert.ok(Number(progress) > 0 && Number(progress) < 100);
    if (liberation) assert.equal(read(x.openbw_mission_string(x.openbw_mission_next_scenario())), 'Zerg05.scx');
    else if (['bwzerg05', 'bwzerg09'].includes(missionId)) assert.ok(x.openbw_mission_countdown() > 0);
    else assert.equal(x.openbw_mission_countdown(), -1, 'Retain the original opening without a manufactured countdown');
    if (missionId === 'bwzerg07') assert.equal(read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => unit[1].includes('Duran') && unit[2] === '3').length, 1, 'The same original Duran rescues naturally during normal recovery');
  }
  if (missionId === 'bwzerg01') {
    const [header, ...scores] = read(x.openbw_mission_leaderboard()).trim().split('\n').map(line => line.split('\t').map(Number));
    assert.deepEqual(header.slice(1), [-1, 7], 'The original goal-score leaderboard retains its seven-Hive goal');
    assert.equal(read(x.openbw_mission_string(header[0])), 'Hives to Rescue');
    assert.deepEqual(scores, [[mission.humanSlot, 7]], 'Only the human remaining-Hive score appears, without computer rows');
    assert.equal(read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => unit[1] === 'Hunter Killer' && Number(unit[2]) === mission.humanSlot).length, 6);
  }
  if (missionId === 'bwterran02') {
    const current = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
    for (const [type, count] of [['Marine', 8], ['Medic', 4], ['Civilian', 3]]) assert.equal(current.filter(unit => unit[1] === type && Number(unit[2]) === mission.humanSlot).length, count, 'The source Dropships deliver the original baseless landing force');
    assert.equal(current.filter(unit => unit[1] === 'Battlecruiser' && unit[2] === '1').length, 18);
    const [header, ...scores] = read(x.openbw_mission_leaderboard()).trim().split('\n').map(line => line.split('\t').map(Number));
    assert.ok(header[0] > 0, 'The original custom-score leaderboard retains its authored title');
    assert.equal(header[1], -1, 'The opening scoreboard displays custom score rather than a unit count');
    assert.deepEqual(scores, [[mission.humanSlot, 0]], 'The original leaderboard excludes computers and displays the human capture score');
  }
  if (['bwterran01', 'bwterran03', 'bwterran04', 'bwterran05a', 'bwterran05b', 'bwterran08'].includes(missionId)) {
    const barracks = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === 'Barracks' && Number(unit[2]) === mission.humanSlot);
    assert.ok(barracks);
    x.openbw_debug_select(Number(barracks[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const marine = read(x.openbw_card()).trim().split('\n').map(line => line.split('\t')).find(row => row[1] === 'Marine');
    assert.ok(marine?.[0]);
    x.openbw_key(1, marine[0].charCodeAt(0), 0); x.openbw_key(0, marine[0].charCodeAt(0), 0); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'The original UED Barracks accepts normal synchronized production input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 24; tick++) x.openbw_step();
    assert.deepEqual(read(x.openbw_resources()).split('\t').slice(0, 2).map(Number), {bwterran01: [200, 0], bwterran03: [450, 100], bwterran04: [150, 150], bwterran05a: [100, 100], bwterran05b: [200, 150], bwterran08: [1450, 300]}[missionId], 'A native Marine costs fifty of the original minerals');
    const [progress, queued] = read(x.openbw_status()).split('\t');
    assert.equal(queued, 'Marine');
    assert.ok(Number(progress) > 0 && Number(progress) < 100, 'Recovery captures the paid Marine still in production');
    if (missionId === 'bwterran03') {
      const [header, ...scores] = read(x.openbw_mission_leaderboard()).trim().split('\n').map(line => line.split('\t').map(Number));
      assert.deepEqual(header.slice(1), [133, 4], 'The original leaderboard displays four Hive kills as its goal');
      assert.deepEqual(scores, [[mission.humanSlot, 4]], 'The goal leaderboard reports remaining Hives, not completed kills');
    }
  }
  if (['bwprotoss03', 'bwprotoss06', 'bwprotoss07', 'bwprotoss08', 'bwzerg08'].includes(missionId)) {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const gateway = owned().find(unit => unit[1] === 'Gateway');
    assert.ok(gateway);
    x.openbw_debug_select(Number(gateway[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const card = read(x.openbw_card()).trim().split('\n').map(line => line.split('\t'));
    assert.ok(card.some(row => row[1] === (missionId === 'bwprotoss08' ? 'Zealot' : 'Dark Templar')), 'The original expansion Gateway exposes source-allowed production');
    const trainingName = ['bwprotoss07', 'bwzerg08'].includes(missionId) ? 'Dark Templar' : 'Zealot';
    const training = card.find(row => row[1] === trainingName);
    assert.ok(training?.[0]);
    x.openbw_key(1, training[0].charCodeAt(0), 0); x.openbw_key(0, training[0].charCodeAt(0), 0); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Expansion base production uses normal synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 24; tick++) x.openbw_step();
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), {bwprotoss03: 150, bwprotoss06: 700, bwprotoss07: 75, bwprotoss08: 900, bwzerg08: 25}[missionId], 'Native Gateway production pays the original unit cost');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), {bwprotoss03: 75, bwprotoss06: 400, bwprotoss07: 50, bwprotoss08: 1000, bwzerg08: 0}[missionId]);
    const [progress, queued] = read(x.openbw_status()).split('\t');
    assert.equal(queued, trainingName, 'The saved production order remains in the original Gateway queue');
    assert.ok(Number(progress) > 0 && Number(progress) < 100, 'Recovery captures paid production still in flight');
    assert.equal(owned().filter(unit => unit[1] === 'Dark Templar').length, missionId === 'bwprotoss07' ? 9 : missionId === 'bwprotoss08' ? 0 : missionId === 'bwzerg08' ? 3 : 2, 'The original Dark Templars remain alongside any unfinished trainee');
    if (missionId === 'bwprotoss06') for (const [type, count] of [['Hatchery', 1], ['Drone', 3], ['Zergling', 6], ['Overlord', 2]]) assert.equal(owned().filter(unit => unit[1] === type).length, count, 'The original opening transfers the Zerg base to the Protoss human owner');
    assert.equal(x.openbw_outcome(), 0);
  }
  if (missionId === 'bwzerg02') {
    const current = () => read(x.openbw_debug_units()).trim().split('\n').filter(Boolean).map(line => line.split('\t'));
    const scv = current().find(unit => unit[1] === 'SCV' && Number(unit[2]) === mission.humanSlot);
    const drone = current().find(unit => unit[1] === 'Drone' && unit[2] === '5');
    assert.ok(scv && drone);
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const cameraX = Math.max(0, Math.min(Number(scv[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(scv[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(camera[1]), cameraY - Number(camera[2]));
    x.openbw_debug_select(Number(scv[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    for (let tick = 0; tick < 32 && !/powerup_type=217 powerup_owner=6/.test(read(x.openbw_debug_dump())); tick++) x.openbw_step();
    assert.match(read(x.openbw_debug_dump()), /carrying=4 powerup_type=217 powerup_owner=6/, 'The original carried Psi Emitter retains source owner 6');
    x.openbw_mouse_button(1, 3, Number(drone[3]) - cameraX, Number(drone[4]) - cameraY, 1);
    x.openbw_mouse_button(0, 3, Number(drone[3]) - cameraX, Number(drone[4]) - cameraY, 1); x.openbw_render(0);
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(bytes.length > 0, 'Normal synchronized SCV movement carries the original Psi Emitter to the Drones');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(mission.humanSlot, bytes.length); x.openbw_out_clear();
    const rescued = () => current().filter(unit => unit[1] === 'Drone' && Number(unit[2]) === mission.humanSlot).length === 2 && Number(read(x.openbw_resources()).split('\t')[0]) === 850;
    for (let tick = 0; tick < 1600 && !rescued(); tick++) x.openbw_step();
    assert.ok(rescued(), 'The original capture triggers grant both Drones and 850/200 resources through normal SCV movement');
  }
  if (missionId === 'bwprotoss02' || missionId === 'bwterran06' || missionId === 'bwzerg02' || missionId === 'bwzerg03') {
    const flight = missionId === 'bwterran06', combine = missionId === 'bwzerg03', zerg = missionId.startsWith('bwzerg'), workerType = flight ? 'SCV' : zerg ? 'Drone' : 'Probe', buildingType = flight ? 109 : zerg ? 131 : 154, buildingName = flight ? 'Supply Depot' : zerg ? 'Hatchery' : 'Nexus';
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const worker = owned().find(unit => unit[1] === workerType);
    assert.ok(worker);
    const current = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const cameraX = Math.max(0, Math.min(Number(worker[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(worker[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(current[1]), cameraY - Number(current[2]));
    x.openbw_debug_select(Number(worker[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    let site = null;
    for (let offsetY = -192; offsetY <= 192 && !site; offsetY += 32) for (let offsetX = -320; offsetX <= 320 && !site; offsetX += 32) {
      const mapX = Math.floor(Number(worker[3]) / 32) * 32 + offsetX + (flight ? 16 : 0), mapY = Math.floor(Number(worker[4]) / 32) * 32 + offsetY + (flight ? 0 : 16);
      if (mapX < cameraX + 160 || mapX > cameraX + 1120 || mapY < cameraY + 64 || mapY > cameraY + 640) continue;
      if ((x.openbw_debug_build_check(buildingType, mapX, mapY) & 3) === 3) site = [mapX - cameraX, mapY - cameraY];
    }
    assert.ok(site, `Native placement supplies a legal ${buildingName} site near the original force`);
    for (const key of ['b', flight ? 's' : zerg ? 'h' : 'n']) { x.openbw_key(1, key.charCodeAt(0), 0); x.openbw_key(0, key.charCodeAt(0), 0); x.openbw_render(0); }
    x.openbw_mouse_button(1, 1, ...site, 1); x.openbw_mouse_button(0, 1, ...site, 1); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, `${buildingName} construction uses normal synchronized input`);
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 600 && !owned().some(unit => unit[1] === buildingName); tick++) x.openbw_step();
    const nexus = owned().find(unit => unit[1] === buildingName);
    assert.ok(nexus, `An original ${workerType} starts native ${buildingName} construction: ${read(x.openbw_debug_dump())}; resources=${read(x.openbw_resources())}; error=${read(x.openbw_error())}`);
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), flight ? 900 : combine ? 450 : zerg ? 550 : 200, 'Native construction pays its original mineral cost');
    assert.equal(owned().filter(unit => unit[1] === workerType).length, flight ? 6 : combine ? 7 : zerg ? 1 : 4);
    if (zerg) assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), combine ? 0 : 200);
    if (flight) {
      assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 200);
      for (const [type, count] of [['Marine', 6], ['Science Vessel', 2]]) assert.equal(owned().filter(unit => unit[1] === type).length, count, 'Paid Depot construction retains the original delivered force');
      const originalValkyries = new Set(units.filter(unit => unit[1] === 'Valkyrie' && unit[2] === '2').map(unit => unit[0]));
      const survivors = owned().filter(unit => unit[1] === 'Valkyrie');
      assert.ok(survivors.length > 0 && survivors.every(unit => originalValkyries.has(unit[0])), 'Surviving Valkyries keep their original actor identities after the unprotected source fight');
    }
    x.openbw_debug_select(Number(nexus[0]), 0); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /\tCancel\t/, 'Recovery is captured during actual paid construction');
    if (combine) {
      const ready = () => owned().some(unit => unit[1] === 'Larva') && read(x.openbw_mission_leaderboard()).length > 0;
      for (let tick = 0; tick < 2400 && !ready(); tick++) x.openbw_step();
      assert.ok(ready(), 'The real paid Hatchery completes and activates the original mineral leaderboard');
      const larva = owned().find(unit => unit[1] === 'Larva');
      x.openbw_debug_select(Number(larva[0]), 0); x.openbw_render(0); x.openbw_out_clear();
      x.openbw_key(1, 100, 0); x.openbw_key(0, 100, 0); x.openbw_render(0);
      const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(bytes.length > 0, 'Normal synchronized Larva morphing spends the original mineral bank');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
      x.openbw_apply(mission.humanSlot, bytes.length); x.openbw_out_clear();
      for (let tick = 0; tick < 24; tick++) x.openbw_step();
      assert.deepEqual(read(x.openbw_resources()).split('\t').slice(0, 2).map(Number), [400, 0]);
      const [progress, queued] = read(x.openbw_status()).split('\t');
      assert.equal(queued, 'Drone'); assert.ok(Number(progress) > 0 && Number(progress) < 100);
      const [header, ...scores] = read(x.openbw_mission_leaderboard()).trim().split('\n').map(line => line.split('\t').map(Number));
      assert.ok(header[0] > 0); assert.equal(header[1], -1);
      assert.deepEqual(scores, [[mission.humanSlot, 400]], 'The original resource leaderboard shows current banked minerals, not total gathered or custom score');
      assert.equal(read(x.openbw_mission_string(x.openbw_mission_next_scenario())), 'Zerg04a.scx');
    }
    assert.equal(x.openbw_outcome(), 0);
  }
  if (['bwprotoss01', 'bwprotoss04', 'bwprotoss05', 'bwterran02', 'bwterran07', 'bwzerg01'].includes(missionId)) {
    const unitName = missionId === 'bwprotoss01' ? 'Zeratul' : missionId === 'bwprotoss05' ? 'Zealot' : missionId === 'bwterran02' ? 'Civilian' : missionId === 'bwterran07' ? 'Samir Duran' : missionId === 'bwzerg01' ? 'Zergling' : 'Probe';
    const actor = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === unitName && Number(unit[2]) === mission.humanSlot);
    assert.ok(actor);
    const word = value => [value & 255, value >> 8 & 255];
    const target = [Number(actor[3]) + 160, Number(actor[4]) + 64];
    const selection = [9, 1, ...word(Number(actor[0]))], movement = [21, ...word(target[0]), ...word(target[1]), 0, 0, 228, 0, 6, 0];
    const bytes = Uint8Array.from([...word(selection.length), ...selection, ...word(movement.length), ...movement]);
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(mission.humanSlot, bytes.length);
    for (let tick = 0; tick < 24; tick++) x.openbw_step();
    const moved = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[0] === actor[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(actor[3]), Number(moved[4]) - Number(actor[4])) > 16, `Normal recorded movement retains and moves the original ${unitName}`);
    assert.equal(x.openbw_outcome(), 0);
  }
  if (missionId === 'terran06' && !recoveryTest) {
    const currentUnits = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
    const word = value => [value & 255, value >> 8 & 255];
    const send = (unit, order, mapX, mapY) => {
      const selection = [9, 1, ...word(Number(unit[0]))];
      const command = [21, ...word(mapX), ...word(mapY), 0, 0, 228, 0, order, 0];
      const bytes = Uint8Array.from([...word(selection.length), ...selection, ...word(command.length), ...command]);
      const pointer = x.openbw_in_ptr(bytes.length);
      new Uint8Array(memory.buffer).set(bytes, pointer);
      x.openbw_apply(mission.humanSlot, bytes.length);
    };
    const raynor = currentUnits().find(unit => unit[1] === 'Jim Raynor' && unit[2] === '0');
    const base = currentUnits().find(unit => unit[1] === 'Command Center' && unit[2] === '6');
    assert.ok(raynor && base, 'Original hero and neutral base for mobile Norad repair');
    send(raynor, 14, Number(base[3]), Number(base[4]));
    for (let tick = 0; tick < 2000 && !currentUnits().some(unit => unit[1] === 'Command Center' && unit[2] === '0'); tick++) x.openbw_step();
    assert.ok(currentUnits().some(unit => unit[1] === 'Command Center' && unit[2] === '0'), 'Normal hero movement rescues the original base');
    for (let tick = 0; tick < 2000 && !currentUnits().some(unit => unit[1].includes('Norad') && unit[2] === '0'); tick++) x.openbw_step();
    const flagship = currentUnits().find(unit => unit[1].includes('Norad') && unit[2] === '0');
    assert.ok(flagship, 'Original crash-site actors naturally rescue Norad II');
    const worker = currentUnits().filter(unit => unit[1] === 'SCV' && unit[2] === '0').sort((first, second) => Math.hypot(+first[3] - +flagship[3], +first[4] - +flagship[4]) - Math.hypot(+second[3] - +flagship[3], +second[4] - +flagship[4]))[0];
    assert.ok(worker, 'Original crash-site SCV');
    x.openbw_set_touch_controls(1);
    x.openbw_debug_select(Number(worker[0]), 0);
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const cameraX = Math.max(0, Math.min(Number(flagship[3]) - 640, x.openbw_map_w() * 32 - 1280));
    const cameraY = Math.max(0, Math.min(Number(flagship[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(camera[1]), cameraY - Number(camera[2]));
    x.openbw_debug_set_life(Number(flagship[0]), 150, -1);
    x.openbw_render(0);
    const screenX = Number(flagship[3]) - cameraX;
    const screenY = Number(flagship[4]) - cameraY;
    const repair = button => {
      x.openbw_out_clear();
      x.openbw_mouse_move(screenX, screenY);
      x.openbw_mouse_button(1, button, screenX, screenY, 1);
      x.openbw_mouse_button(0, button, screenX, screenY, 1);
      x.openbw_render(0);
      const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      let repairOrder;
      for (let offset = 0; offset < bytes.length;) {
        const length = bytes[offset] | bytes[offset + 1] << 8;
        offset += 2;
        if (bytes[offset] === 21) repairOrder = bytes.slice(offset, offset + length);
        offset += length;
      }
      assert.equal(repairOrder?.[9], 34, 'Mobile Norad targeting must emit Repair, not Move or selection');
      assert.equal(repairOrder[5] | repairOrder[6] << 8, Number(flagship[0]), 'Repair targets the original crashed Norad II');
      const pointer = x.openbw_in_ptr(bytes.length);
      new Uint8Array(memory.buffer).set(bytes, pointer);
      x.openbw_apply(mission.humanSlot, bytes.length);
      x.openbw_out_clear();
    };
    assert.equal(x.openbw_touch_button(screenX, screenY), 3, 'Plain SCV tap prioritizes repairing the downed flagship');
    const flagshipLife = () => {
      x.openbw_debug_select(Number(flagship[0]), 0);
      const life = Number(read(x.openbw_wires()).split('\t')[2]);
      x.openbw_debug_select(Number(worker[0]), 0);
      x.openbw_render(0);
      return life;
    };
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 0, 'Original mission has no gas before harvesting');
    repair(x.openbw_touch_button(screenX, screenY));
    for (let tick = 0; tick < 240; tick++) x.openbw_step();
    assert.ok(flagshipLife() <= 150, 'An emitted Repair order cannot bypass the original gas cost');
    x.openbw_debug_resources(1000, 1000);
    for (const button of [x.openbw_touch_button(screenX, screenY), 3]) {
      x.openbw_debug_set_life(Number(flagship[0]), 150, -1);
      repair(button);
      for (let tick = 0; tick < 240; tick++) x.openbw_step();
      assert.ok(flagshipLife() > 150, 'Affordable tap and long-press Repair each increase the burning flagship HP');
    }
    console.log('Norad II mobile tap/long-press targeting and actual repair passed.');
  }
  if (missionId === 'terran05') {
    const raynor = human.find(unit => unit[1] === 'Jim Raynor');
    const kerrigan = units.find(unit => unit[1] === 'Sarah Kerrigan');
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    assert.ok(raynor && kerrigan && camera);
    const cameraX = Math.max(0, Number(kerrigan[3]) - 320);
    const cameraY = Math.max(0, Number(kerrigan[4]) - 240);
    x.openbw_debug_select(Number(raynor[0]), 0);
    x.openbw_pan(cameraX - Number(camera[1]), cameraY - Number(camera[2]));
    x.openbw_key(1, 109, 0);
    x.openbw_key(0, 109, 0);
    x.openbw_mouse_button(1, 1, Number(kerrigan[3]) - cameraX, Number(kerrigan[4]) - cameraY, 1);
    x.openbw_mouse_button(0, 1, Number(kerrigan[3]) - cameraX, Number(kerrigan[4]) - cameraY, 1);
    x.openbw_render(0);
    const commands = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    const input = x.openbw_in_ptr(commands.length);
    new Uint8Array(memory.buffer).set(commands, input);
    x.openbw_apply(mission.humanSlot, commands.length);
    x.openbw_out_clear();
    for (let tick = 0; tick < 2500; tick++) x.openbw_step();
    const rescued = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === 'Sarah Kerrigan');
    assert.equal(Number(rescued[2]), mission.humanSlot, 'Normal movement and native proximity rescue Kerrigan');
    x.openbw_debug_select(Number(rescued[0]), 0);
    x.openbw_render(0);
    assert.match(read(x.openbw_card()), /Cloak/);
    assert.match(read(x.openbw_card()), /Lockdown/);
    for (const label of ['Decloak', 'Cloak']) {
      x.openbw_key(1, 99, 0);
      x.openbw_key(0, 99, 0);
      x.openbw_render(0);
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      const pointer = x.openbw_in_ptr(output.length);
      new Uint8Array(memory.buffer).set(output, pointer);
      x.openbw_apply(mission.humanSlot, output.length);
      x.openbw_out_clear();
      for (let tick = 0; tick < 200; tick++) x.openbw_step();
      x.openbw_render(0);
      assert.match(read(x.openbw_card()), new RegExp(`\\t${label}\\t`), 'Hero cloak card follows native cloak/decloak state');
    }
    console.log('Revolution normal hero rescue and cloak controls passed.');
  }
  if (missionId === 'zerg01') {
    const hatchery = human.find(unit => unit[1] === 'Hatchery');
    x.openbw_debug_select(Number(hatchery[0]), 0); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /\tSelect Larva\t/, 'Native Zerg Hatchery card selects Larva');
    const larva = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => Number(unit[2]) === mission.humanSlot && unit[1] === 'Larva');
    assert.ok(larva);
    const drone = human.find(unit => unit[1] === 'Drone');
    x.openbw_debug_select(Number(larva[0]), 0); x.openbw_debug_select(Number(drone[0]), 1); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /^Drone\t/, 'A mixed Larva/Drone group defaults to the Drone regardless of selection order');
    assert.equal(read(x.openbw_wires()).trim().split('\n').length, 2, 'Both unit types remain visually selected');
    x.openbw_key(1, 98, 0); x.openbw_key(0, 98, 0); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /^Build\t/, 'Active Drone exposes building choices while Larva stays selected');
    x.openbw_key(1, 115, 0); x.openbw_key(0, 115, 0); x.openbw_render(0);
    assert.equal(x.openbw_cursor(), 2, 'Active Drone can arm building placement in a mixed group');
    x.openbw_key(1, 0, 43); x.openbw_key(0, 0, 43); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /^Larva\t/, 'Tab cycles the command card to the other selected unit type');
    assert.notEqual(x.openbw_cursor(), 2, 'Cycling cancels the previous subgroup building preview');
    assert.equal(read(x.openbw_wires()).trim().split('\n').length, 2, 'Tab never shrinks the visual selection');
    x.openbw_key(1, 0, 225); x.openbw_key(1, 0, 43); x.openbw_key(0, 0, 43); x.openbw_key(0, 0, 225); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /^Drone\t/, 'Shift+Tab cycles back through selected unit types');
    x.openbw_key(1, 0, 43); x.openbw_key(0, 0, 43); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /\tDrone\t/, 'Larva exposes native Drone morph');
    x.openbw_out_clear(); x.openbw_key(1, 100, 0); x.openbw_key(0, 100, 0);
    x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Drone morph uses the normal synchronized command stream');
    assert.equal(output[2], 9); assert.equal(output[3], 1, 'Only the active Larva subgroup is synchronized for morphing');
    assert.equal(output[4] | output[5] << 8, Number(larva[0]));
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    const after = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
    assert.equal(after.filter(unit => Number(unit[2]) === mission.humanSlot && unit[1] === 'Drone').length, 3, 'A native Larva becomes the third Drone');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 150, 'Native Drone morph pays fifty minerals');
    console.log('Among the Ruins native Hatchery/Larva controls and paid Drone morph passed.');
    if (!recoveryTest) {
      const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
      const selectedIds = () => read(x.openbw_wires()).trim().split('\n').filter(Boolean).map(line => Number(line.split('\t')[0]));
      const press = symbol => { x.openbw_key(1, symbol.charCodeAt(0), 0); x.openbw_key(0, symbol.charCodeAt(0), 0); x.openbw_render(0); };
      const applyQueued = () => {
        const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
        assert.ok(bytes.length > 0);
        new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
        x.openbw_apply(mission.humanSlot, bytes.length); x.openbw_out_clear();
      };
      x.openbw_debug_resources(2000, 1000);
      const worker = owned().find(unit => unit[1] === 'Drone');
      x.openbw_debug_select(Number(worker[0]), 0); x.openbw_render(0);
      const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
      let site = null;
      for (let vertical = -480; vertical <= 160 && !site; vertical += 32) for (let horizontal = -256; horizontal <= 576 && !site; horizontal += 32) {
        const mapX = Number(hatchery[3]) + horizontal, mapY = Number(hatchery[4]) + vertical;
        if (Math.hypot(horizontal, vertical) < 384 || mapX < Number(camera[1]) + 160 || mapX > Number(camera[1]) + 1120 || mapY < Number(camera[2]) + 64 || mapY > Number(camera[2]) + 600) continue;
        if ((x.openbw_debug_build_check(131, mapX, mapY) & 3) === 3) site = [mapX - Number(camera[1]), mapY - Number(camera[2])];
      }
      assert.ok(site, 'A second native Hatchery fits in the same viewport for parent-specific selection');
      press('b'); press('h');
      x.openbw_mouse_button(1, 1, ...site, 1); x.openbw_mouse_button(0, 1, ...site, 1); x.openbw_render(0);
      applyQueued();
      let secondBase = null, completed = false;
      for (let tick = 0; tick < 3000 && !completed; tick++) {
        x.openbw_step();
        if (tick % 16) continue;
        secondBase = owned().find(unit => unit[1] === 'Hatchery' && Number(unit[0]) !== Number(hatchery[0]));
        if (secondBase) { x.openbw_debug_select(Number(secondBase[0]), 0); x.openbw_render(0); const card = read(x.openbw_card()); completed = /\tSelect Larva\t/.test(card) && !/\tCancel\t/.test(card); }
      }
      assert.ok(completed, 'Second Hatchery completes through paid native Drone construction');
      for (let tick = 0; tick < 64; tick++) x.openbw_step();
      x.openbw_debug_select(Number(secondBase[0]), 0); x.openbw_render(0); press('s');
      assert.match(read(x.openbw_card()), /^Larva\t/);
      const allLarvae = owned().filter(unit => unit[1] === 'Larva'), selectedLarvae = allLarvae.filter(unit => selectedIds().includes(Number(unit[0])));
      assert.ok(selectedLarvae.length > 0 && selectedLarvae.length < allLarvae.length, 'S selects only the chosen Hatchery Larva, not other nearby Larva');
      assert.ok(selectedLarvae.every(unit => Math.hypot(Number(unit[3]) - Number(secondBase[3]), Number(unit[4]) - Number(secondBase[4])) < 192), 'Selected Larva belong to the requested Hatchery');
      press('o'); applyQueued();
      for (let tick = 0; tick < 8; tick++) x.openbw_step();
      x.openbw_debug_select(Number(secondBase[0]), 0); x.openbw_render(0);
      press('s'); press('s');
      assert.match(read(x.openbw_card()), /^Hatchery\t/, 'An empty Hatchery stays selected when S is pressed repeatedly');
      assert.deepEqual(selectedIds(), [Number(secondBase[0])], 'Empty Hatchery selection does not jump to another base Larva');
      let spawned = false;
      for (let tick = 0; tick < 600 && !spawned; tick++) { x.openbw_step(); press('s'); spawned = /^Larva\t/.test(read(x.openbw_card())); }
      assert.ok(spawned, 'Repeated S selects that Hatchery Larva when native spawning produces one');
      const focusedLarva = owned().find(unit => selectedIds().includes(Number(unit[0]))), overlord = owned().find(unit => unit[1] === 'Overlord');
      x.openbw_debug_select(Number(overlord[0]), 0); x.openbw_debug_select(Number(focusedLarva[0]), 1); x.openbw_render(0);
      assert.match(read(x.openbw_card()), /^Overlord\t/);
      x.openbw_key(1, 0, 43); x.openbw_key(0, 0, 43); x.openbw_render(0);
      assert.match(read(x.openbw_card()), /^Larva\t/); press('d'); applyQueued();
      for (let tick = 0; tick < 600; tick++) x.openbw_step();
      x.openbw_render(0);
      assert.match(read(x.openbw_card()), /^Drone\t/, 'A manually chosen subgroup follows its unit through morphing beside a higher-priority unit');
      console.log('Parent-specific Hatchery Larva selection, empty retention and repeated-S spawning checks passed.');
    }
  }
  if (missionId === 'zerg02') {
    const worker = human.find(unit => unit[1] === 'Drone'), chrysalis = human.find(unit => unit[1].includes('Beacon'));
    assert.ok(worker && chrysalis, 'Original Drone and standing Chrysalis marker exist');
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    x.openbw_pan(-Number(camera[1]), -Number(camera[2]));
    x.openbw_debug_select(Number(worker[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_mouse_button(1, 3, Number(chrysalis[3]), Number(chrysalis[4]), 1);
    x.openbw_mouse_button(0, 3, Number(chrysalis[3]), Number(chrysalis[4]), 1); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.equal(output[2], 9); assert.equal(output[3], 1, 'Normal Chrysalis right-click uses the synchronized worker command stream');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    let carried = false;
    for (let tick = 0; tick < 1000 && !carried; tick++) {
      x.openbw_step();
      if (tick % 16) continue;
      consume();
      carried = /carrying=4 powerup_type=216 powerup_owner=11/.test(read(x.openbw_debug_dump()));
    }
    assert.ok(carried, 'Native Drone movement carries the original neutral Chrysalis while preserving its source owner');
    for (let tick = 0; tick < 64; tick++) x.openbw_step();
    consume();
    const rescueDialogue = events.find(event => event[3] === 7);
    assert.ok(rescueDialogue, 'Original Hunter Killer rescue emits its authored transmission');
    assert.match(read(x.openbw_mission_string(rescueDialogue[5])), /DAGGOTH/, 'Original rescue dialogue text is preserved');
    assert.equal(x.openbw_mission_countdown(), -1, 'Normal carried Chrysalis does not invent a recovery countdown');
    assert.equal(read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => unit[1] === 'Hunter Killer' && unit[2] === String(mission.humanSlot)).length, 6, 'The same normal move rescues the original Hunter Killers');
    console.log('Egression normal right-click Chrysalis pickup and original Hunter Killer rescue passed.');
  }
  if (missionId === 'zerg07') {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const press = symbol => { x.openbw_key(1, symbol.charCodeAt(0), 0); x.openbw_key(0, symbol.charCodeAt(0), 0); x.openbw_render(0); };
    const applyQueued = () => {
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'Original Culling base construction/morph uses synchronized input');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    };
    const worker = owned().find(unit => unit[1] === 'Drone');
    assert.ok(worker);
    x.openbw_debug_select(Number(worker[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    let site = null;
    for (let vertical = -224; vertical <= 64 && !site; vertical += 32) for (let horizontal = -256; horizontal <= 256 && !site; horizontal += 32) {
      const mapX = Math.floor(Number(worker[3]) / 32) * 32 + horizontal, mapY = Math.floor(Number(worker[4]) / 32) * 32 + 16 + vertical;
      if (mapX < Number(camera[1]) + 160 || mapX > Number(camera[1]) + 1120 || mapY < Number(camera[2]) + 64 || mapY > Number(camera[2]) + 650) continue;
      if ((x.openbw_debug_build_check(131, mapX, mapY) & 3) === 3) site = [mapX - Number(camera[1]), mapY - Number(camera[2])];
    }
    assert.ok(site, 'A legal Hatchery site is reachable from the original baseless start');
    press('b'); press('h');
    x.openbw_mouse_button(1, 1, ...site, 1); x.openbw_mouse_button(0, 1, ...site, 1); x.openbw_render(0); applyQueued();
    let hatchery = null, completed = false;
    for (let tick = 0; tick < 3600 && !completed; tick++) {
      x.openbw_step();
      if (tick % 16) continue;
      hatchery = owned().find(unit => unit[1] === 'Hatchery');
      if (hatchery) { x.openbw_debug_select(Number(hatchery[0]), 0); x.openbw_render(0); completed = /\tSelect Larva\t/.test(read(x.openbw_card())) && !/\tCancel\t/.test(read(x.openbw_card())); }
    }
    assert.ok(completed, 'The original Drone completes a Hatchery through normal native construction');
    assert.equal(owned().filter(unit => unit[1] === 'Drone').length, 3, 'Building consumes the original Drone rather than granting an extra structure');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 500, 'Original 800 minerals pay the normal 300-mineral Hatchery cost');
    for (let tick = 0; tick < 64; tick++) x.openbw_step();
    x.openbw_debug_select(Number(hatchery[0]), 0); x.openbw_render(0); press('s');
    assert.match(read(x.openbw_card()), /^Larva\t/, 'The newly built Hatchery supplies native Larva');
    press('d'); applyQueued();
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    assert.equal(owned().filter(unit => unit[1] === 'Drone').length, 4, 'Native Larva production replaces the consumed Drone');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 450, 'Native Drone production pays fifty additional minerals without test funding');
    console.log('The Culling original paid Hatchery construction, native Larva/Drone production and no-invented-dialogue checks passed.');
  }
  if (missionId === 'protoss01') {
    const currentUnits = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
    const owned = () => currentUnits().filter(unit => unit[2] === '7');
    const applyQueued = () => {
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'First Strike uses normal synchronized player commands');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    };
    const fenix = units.find(unit => unit[1].includes('Fenix') && unit[2] === '2');
    const originalNexus = units.find(unit => unit[1] === 'Nexus' && unit[2] === '1');
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const cameraX = Math.max(0, Number(fenix[3]) - 640), cameraY = Math.max(0, Number(fenix[4]) - 400);
    x.openbw_pan(cameraX - Number(camera[1]), cameraY - Number(camera[2]));
    human.forEach((unit, index) => x.openbw_debug_select(Number(unit[0]), index ? 1 : 0)); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 97, 0); x.openbw_key(0, 97, 0); x.openbw_render(0);
    x.openbw_mouse_button(1, 1, Number(fenix[3]) - cameraX, Number(fenix[4]) - cameraY, 1);
    x.openbw_mouse_button(0, 1, Number(fenix[3]) - cameraX, Number(fenix[4]) - cameraY, 1); x.openbw_render(0); applyQueued();
    for (let tick = 0; tick < 4000 && !owned().some(unit => unit[0] === originalNexus[0]); tick++) x.openbw_step();
    assert.ok(owned().some(unit => unit[0] === originalNexus[0]), `Normal army Attack-move and source Observer rescue the original Antioch Nexus: frame ${x.openbw_frame()}, outcome ${x.openbw_outcome()}, Fenix ${currentUnits().filter(unit => unit[1].includes('Fenix')).map(unit => unit.slice(0, 5).join(':')).join(',')}`);
    assert.ok(owned().some(unit => unit[0] === fenix[0]), 'The same original Fenix is naturally rescued');
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    consume();
    assert.ok(events.some(event => event[3] === 7), 'Actual Fenix contact emits the original meeting transmission');
    assert.equal(owned().filter(unit => unit[1] === 'Probe').length, 0, 'Rescue must not grant an invented worker');
    console.log('First Strike normal Fenix/Antioch rescue and original meeting dialogue passed.');
  }
  if (['protoss01', 'protoss02', 'protoss03', 'protoss05', 'protoss07'].includes(missionId)) {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const nexus = owned().find(unit => unit[1] === 'Nexus');
    const initialProbes = owned().filter(unit => unit[1] === 'Probe').length;
    const initialMinerals = Number(read(x.openbw_resources()).split('\t')[0]);
    assert.ok(nexus, 'Original owned Nexus permits normal player production');
    x.openbw_debug_select(Number(nexus[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const probeCommand = read(x.openbw_card()).split('\n').map(line => line.split('\t')).find(row => row[1] === 'Probe');
    assert.ok(probeCommand?.[0], 'Original mission permits native Probe production');
    x.openbw_key(1, probeCommand[0].charCodeAt(0), 0); x.openbw_key(0, probeCommand[0].charCodeAt(0), 0); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Probe production uses normal synchronized player input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    assert.equal(owned().filter(unit => unit[1] === 'Probe').length, initialProbes + 1, 'Original player resources produce one actual Probe');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), initialMinerals - 50, 'Native Probe production charges fifty minerals without test funding');
    console.log(`${mission.title} paid native Probe production passed.`);
  }
  if (missionId === 'protoss05' || missionId === 'terran08') {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const terran = missionId === 'terran08';
    const ship = owned().find(unit => unit[1] === (terran ? 'Dropship' : 'Shuttle'));
    const passengers = owned().filter(unit => unit[1] === (terran ? 'Marine' : 'Zealot')).slice(0, terran ? 3 : 1);
    assert.ok(ship && passengers.length === (terran ? 3 : 1), 'Original transport and escort remain available');
    const applyQueued = () => {
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'Transport controls use normal synchronized input');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    };
    const card = () => read(x.openbw_card()).trim().split('\n').slice(1).map(row => row.split('\t'));
    const cargo = () => card().filter(row => row[10]?.startsWith('unload:'));
    const selectShip = () => { x.openbw_debug_select(Number(ship[0]), 0); x.openbw_render(0); };
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    passengers.forEach((unit, index) => x.openbw_debug_select(Number(unit[0]), index ? 1 : 0));
    x.openbw_render(0); x.openbw_out_clear();
    const targetX = Number(ship[3]) - Number(camera[1]), targetY = Number(ship[4]) - Number(camera[2]);
    x.openbw_mouse_button(1, 3, targetX, targetY, 1); x.openbw_mouse_button(0, 3, targetX, targetY, 1); x.openbw_render(0); applyQueued();
    selectShip();
    for (let tick = 0; tick < 600 && cargo().length !== passengers.length; tick++) { x.openbw_step(); x.openbw_render(0); }
    assert.equal(cargo().length, passengers.length, 'All selected passengers board the original transport');
    if (terran) {
      x.openbw_set_touch_controls(1);
      for (let tick = 0; tick < 24; tick++) x.openbw_step();
      x.openbw_render(0);
      const single = cargo()[0];
      assert.equal(single[1], 'Unload Marine');
      assert.equal(activateCommand(x, single[10]), 1);
      applyQueued(); x.openbw_render(0);
      assert.equal(cargo().length, passengers.length - 1, 'The passenger button unloads just its Marine');
      const ejectedId = Number(single[10].split(':').at(-1));
      assert.ok(passengers.some(unit => Number(unit[0]) === ejectedId));
      passengers.splice(passengers.findIndex(unit => Number(unit[0]) === ejectedId), 1);
    }
    const unload = card().find(row => row[1] === 'Unload All');
    assert.equal(unload?.[2], '1', 'A boarded escort enables Unload All');
    const shipPosition = owned().find(unit => unit[0] === ship[0]).slice(3, 5).map(Number);
    if (terran) {
      const previousRoute = shipPosition.map((position, axis) => position - Number(camera[axis + 1]) - (axis ? 160 : 128));
      x.openbw_mouse_button(1, 3, ...previousRoute, 1); x.openbw_mouse_button(0, 3, ...previousRoute, 1); x.openbw_render(0); applyQueued();
      for (let tick = 0; tick < 12; tick++) x.openbw_step();
      x.openbw_render(0);
      const flying = owned().find(unit => unit[0] === ship[0]);
      assert.equal(flying[5], '6', 'The Dropship is already flying an ordinary Move route');
      assert.notDeepEqual(flying.slice(3, 5).map(Number), shipPosition, 'The ship is in motion before retargeting');
      assert.equal(cargo().length, passengers.length);
    }
    const landing = owned().filter(unit => unit[1] === (terran ? 'SCV' : 'Zealot') && !passengers.some(passenger => unit[0] === passenger[0]))
      .map(unit => unit.slice(3, 5).map(Number)).sort((left, right) =>
        Math.hypot(right[0] - shipPosition[0], right[1] - shipPosition[1]) - Math.hypot(left[0] - shipPosition[0], left[1] - shipPosition[1]))[0];
    assert.ok(Math.hypot(landing[0] - shipPosition[0], landing[1] - shipPosition[1]) > 48, 'Choose a destination away from the loaded ship');
    x.openbw_out_clear(); assert.equal(activateCommand(x, unload[10]), 1); x.openbw_render(0);
    assert.ok([1, 4].includes(x.openbw_cursor()), 'Unload All waits for a destination');
    assert.equal(x.openbw_out_len(), 0, 'Arming Unload All does not unload or move');
    const dropPoint = landing.map((position, axis) => position - Number(camera[axis + 1]));
    x.openbw_mouse_button(1, 1, ...dropPoint, 1); x.openbw_mouse_button(0, 1, ...dropPoint, 1); x.openbw_render(0); applyQueued();
    assert.equal(owned().find(unit => unit[0] === ship[0])[5], '112', 'The target click sends the native MoveUnload order');
    for (let tick = 0; tick < 400; tick++) {
      x.openbw_step(); x.openbw_render(0);
      const movingShip = owned().find(unit => unit[0] === ship[0]);
      if (movingShip[5] === '112') assert.equal(cargo().length, passengers.length, 'Cargo stays aboard during the flight');
      if (!cargo().length) break;
    }
    assert.equal(cargo().length, 0, 'The transport finishes unloading');
    assert.equal(card().find(row => row[1] === 'Unload All')?.[2], '0', 'An empty transport cannot arm Unload All');
    for (const passenger of passengers) {
      const landed = owned().find(unit => unit[0] === passenger[0]);
      assert.ok(landed && Math.hypot(Number(landed[3]) - landing[0], Number(landed[4]) - landing[1]) < 64,
        'Each original passenger unloads at the chosen destination');
    }
    if (!terran) assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 100, 'Transport commands do not change resource costs');
    assert.equal(x.openbw_outcome(), 0, 'Local boarding and unloading cannot complete the mission');
    console.log(`${mission.title} native ${ship[1]} boarding and destination unloading passed.`);
  }
  if (missionId === 'protoss10') {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    for (const [type, count] of [['SCV', 4], ['Marine', 12], ['Firebat', 2], ['Command Center', 1], ['Supply Depot', 3], ['Barracks', 1], ['Bunker', 2], ['Engineering Bay', 1], ['Missile Turret', 1]]) assert.equal(owned().filter(unit => unit[1] === type).length, count, `Original source creates ${type} under the same human owner`);
    const barracks = owned().find(unit => unit[1] === 'Barracks'), gantrithor = owned().find(unit => unit[1].includes('Gantrithor'));
    assert.ok(barracks && gantrithor && owned().some(unit => unit[1].includes('Hyperion')) && owned().some(unit => unit[1] === 'Zeratul'), 'Original setup and native rescue retain all three heroes and both bases');
    const produce = (unit, label) => {
      x.openbw_debug_select(Number(unit[0]), 0); x.openbw_render(0); x.openbw_out_clear();
      const command = read(x.openbw_card()).trim().split('\n').map(line => line.split('\t')).find(row => row[1] === label);
      assert.ok(command?.[0], `Original producer exposes ${label}`);
      x.openbw_key(1, command[0].charCodeAt(0), 0); x.openbw_key(0, command[0].charCodeAt(0), 0); x.openbw_render(0);
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'Dual-race production uses normal synchronized input');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    };
    produce(barracks, 'Marine');
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    assert.equal(owned().filter(unit => unit[1] === 'Marine').length, 13, 'A source-created Terran Barracks completes one native Marine for the Protoss human');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 50, 'Normal Marine production pays fifty original minerals');
    produce(gantrithor, 'Build Interceptor');
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    assert.equal(owned().filter(unit => unit[1].includes('Interceptor')).length, 1, 'Original Gantrithor completes one actual paid native Interceptor');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 25, 'Both races share the original hundred minerals and pay normal production costs');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[1]), 100, 'Normal Marine and Interceptor production does not invent gas spending or funding');
    const current = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/), cameraX = Math.max(0, Math.min(Number(gantrithor[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(gantrithor[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(current[1]), cameraY - Number(current[2]));
    x.openbw_debug_select(Number(gantrithor[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 109, 0); x.openbw_key(0, 109, 0);
    const targetX = Number(gantrithor[3]) + 160 - cameraX, targetY = Number(gantrithor[4]) - 96 - cameraY;
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
    const movement = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(movement.length > 0, 'Original Gantrithor flight uses normal synchronized human input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(movement.length), movement.length).set(movement);
    x.openbw_apply(mission.humanSlot, movement.length); x.openbw_out_clear();
    for (let tick = 0; tick < 96; tick++) x.openbw_step();
    const moved = owned().find(unit => unit[0] === gantrithor[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(gantrithor[3]), Number(moved[4]) - Number(gantrithor[4])) > 48, 'The same original Gantrithor moves through native flight without teleportation');
    assert.equal(x.openbw_outcome(), 0, 'Paid dual-race production and local hero flight cannot bypass the original Overmind objective');
    console.log('Eye of the Storm normal paid Terran/Protoss production and original Gantrithor flight passed.');
  }
  if (missionId === 'protoss09') {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const worker = owned().find(unit => unit[1] === 'Probe'), arbiter = owned().find(unit => unit[1] === 'Arbiter');
    assert.ok(worker && arbiter && owned().some(unit => unit[1] === 'Zeratul') && owned().some(unit => unit[1].includes('Fenix')), 'Native opening rescue retains the original heroes, worker and Arbiter');
    const current = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/), cameraX = Math.max(0, Math.min(Number(worker[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(worker[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(current[1]), cameraY - Number(current[2]));
    const applyQueued = () => {
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'Original Protoss construction/flight uses normal synchronized input');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    };
    x.openbw_debug_select(Number(worker[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    let site = null;
    for (let offsetY = -192; offsetY <= 64 && !site; offsetY += 32) for (let offsetX = -192; offsetX <= 192 && !site; offsetX += 32) {
      const mapX = Math.floor(Number(worker[3]) / 32) * 32 + offsetX, mapY = Math.floor(Number(worker[4]) / 32) * 32 + offsetY;
      if (mapX < cameraX + 160 || mapX > cameraX + 1120 || mapY < cameraY + 64 || mapY > cameraY + 640) continue;
      if ((x.openbw_debug_build_check(156, mapX, mapY) & 3) === 3) site = [mapX - cameraX, mapY - cameraY];
    }
    assert.ok(site, 'Native placement supplies a legal Pylon site near the original baseless start');
    for (const key of ['b', 'p']) { x.openbw_key(1, key.charCodeAt(0), 0); x.openbw_key(0, key.charCodeAt(0), 0); x.openbw_render(0); }
    x.openbw_mouse_button(1, 1, ...site, 1); x.openbw_mouse_button(0, 1, ...site, 1); x.openbw_render(0); applyQueued();
    let completed = false;
    for (let tick = 0; tick < 1500 && !completed; tick++) {
      x.openbw_step();
      if (tick % 16) continue;
      const pylon = owned().find(unit => unit[1] === 'Pylon');
      if (pylon) { x.openbw_debug_select(Number(pylon[0]), 0); x.openbw_render(0); completed = !/\tCancel\t/.test(read(x.openbw_card())); }
    }
    assert.ok(completed, 'An original Probe completes a paid native Pylon without a granted base');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 900, 'Original 1000 minerals pay the native 100-mineral Pylon cost');
    assert.equal(owned().filter(unit => unit[1] === 'Probe').length, 4, 'Protoss construction retains the original Probe');
    x.openbw_debug_select(Number(arbiter[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    assert.doesNotMatch(read(x.openbw_card()), /\t(?:Recall|Stasis Field)\t/, 'The original ordinary Arbiter cannot bypass authored missing Recall/Stasis research');
    x.openbw_key(1, 109, 0); x.openbw_key(0, 109, 0);
    const targetX = Number(arbiter[3]) + 160 - cameraX, targetY = Number(arbiter[4]) - 160 - cameraY;
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0); applyQueued();
    for (let tick = 0; tick < 96; tick++) x.openbw_step();
    const moved = owned().find(unit => unit[0] === arbiter[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(arbiter[3]), Number(moved[4]) - Number(arbiter[4])) > 48, 'The same original Arbiter flies without teleportation');
    assert.equal(x.openbw_outcome(), 0, 'Paid construction and normal flight do not bypass the two Cerebrate/Zeratul gates');
    console.log('Shadow Hunters paid original Probe construction and native Arbiter flight passed.');
  }
  if (missionId === 'protoss08') {
    const owned = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => Number(unit[2]) === mission.humanSlot);
    const carrier = owned().find(unit => unit[1] === 'Carrier');
    assert.ok(carrier && owned().some(unit => unit[1].includes('Fenix')) && owned().some(unit => unit[1].includes('Hyperion')), 'Original setup and native rescue retain the original Carrier, Fenix and Raynor');
    x.openbw_debug_select(Number(carrier[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const interceptor = read(x.openbw_card()).trim().split('\n').map(line => line.split('\t')).find(row => row[1] === 'Build Interceptor');
    assert.ok(interceptor?.[0], 'The original empty Carrier exposes native Interceptor production');
    x.openbw_key(1, interceptor[0].charCodeAt(0), 0); x.openbw_key(0, interceptor[0].charCodeAt(0), 0); x.openbw_render(0);
    const production = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(production.length > 0, 'Interceptor production uses normal synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(production.length), production.length).set(production);
    x.openbw_apply(mission.humanSlot, production.length); x.openbw_out_clear();
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    assert.equal(owned().filter(unit => unit[1].includes('Interceptor')).length, 1, 'Native player production adds one actual original Carrier fighter');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 45, 'Native Interceptor production charges twenty-five of the original seventy minerals without test funding');
    const current = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/), cameraX = Math.max(0, Math.min(Number(carrier[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(carrier[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(current[1]), cameraY - Number(current[2]));
    x.openbw_debug_select(Number(carrier[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 109, 0); x.openbw_key(0, 109, 0);
    const targetX = Number(carrier[3]) + 160 - cameraX, targetY = Number(carrier[4]) - 96 - cameraY;
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
    const movement = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(movement.length > 0, 'Original Carrier flight uses normal synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(movement.length), movement.length).set(movement);
    x.openbw_apply(mission.humanSlot, movement.length); x.openbw_out_clear();
    for (let tick = 0; tick < 96; tick++) x.openbw_step();
    const moved = owned().find(unit => unit[0] === carrier[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(carrier[3]), Number(moved[4]) - Number(carrier[4])) > 48, 'The same original Carrier moves through native flight without teleportation');
    assert.equal(x.openbw_outcome(), 0, 'Paid ammunition and local flight cannot bypass the original Stasis Cell objective');
    console.log('The Trial of Tassadar native paid Interceptor production and original Carrier flight passed.');
  }
  if (['protoss04', 'protoss06'].includes(missionId)) {
    const templar = missionId === 'protoss04' ? human.find(unit => unit[1] === 'High Templar') : read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === 'Tassadar' && unit[2] === '7');
    assert.ok(templar, 'Original spellcaster supplies native controls without a substitute or ownership grant');
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/), cameraX = Math.max(0, Math.min(Number(templar[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(templar[4]) - 400, x.openbw_map_h() * 32 - 800));
    x.openbw_pan(cameraX - Number(camera[1]), cameraY - Number(camera[2]));
    x.openbw_debug_select(Number(templar[0]), 0); x.openbw_render(0);
    const storm = read(x.openbw_card()).trim().split('\n').map(line => line.split('\t')).find(line => line[1] === 'Psionic Storm');
    assert.ok(storm?.[0], 'Original mission permits this caster to use Psionic Storm without a research grant');
    const energy = Number(read(x.openbw_card()).match(/Energy (\d+)/)[1]);
    x.openbw_out_clear(); x.openbw_key(1, storm[0].charCodeAt(0), 0); x.openbw_key(0, storm[0].charCodeAt(0), 0);
    const targetX = Number(templar[3]) + 128 - cameraX, targetY = Number(templar[4]) + 128 - cameraY;
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Original caster Storm uses normal synchronized targeted-spell input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 96; tick++) x.openbw_step();
    x.openbw_render(0);
    assert.ok(Number(read(x.openbw_card()).match(/Energy (\d+)/)[1]) <= energy - 70, 'Native Storm pays its seventy-five-energy cost with normal regeneration');
    x.openbw_out_clear(); x.openbw_key(1, 109, 0); x.openbw_key(0, 109, 0);
    const moveX = Number(templar[3]) - 96 - cameraX, moveY = Number(templar[4]) - 96 - cameraY;
    x.openbw_mouse_button(1, 1, moveX, moveY, 1); x.openbw_mouse_button(0, 1, moveX, moveY, 1); x.openbw_render(0);
    const movement = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(movement.length > 0, 'Original caster movement uses normal synchronized input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(movement.length), movement.length).set(movement);
    x.openbw_apply(mission.humanSlot, movement.length); x.openbw_out_clear();
    for (let tick = 0; tick < 96; tick++) x.openbw_step();
    const moved = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[0] === templar[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(templar[3]), Number(moved[4]) - Number(templar[4])) > 32, 'The same original caster moves through native pathing');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 0, 'Control checks cannot inject minerals into the original mission');
    console.log(`${mission.title} native paid Storm and normal movement controls passed.`);
  }
  if (['protoss03', 'protoss07'].includes(missionId)) {
    const scout = human.find(unit => unit[1] === 'Scout');
    if (missionId === 'protoss07') {
      const current = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/), cameraX = Math.max(0, Math.min(Number(scout[3]) - 640, x.openbw_map_w() * 32 - 1280)), cameraY = Math.max(0, Math.min(Number(scout[4]) - 400, x.openbw_map_h() * 32 - 800));
      x.openbw_pan(cameraX - Number(current[1]), cameraY - Number(current[2]));
    }
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    x.openbw_debug_select(Number(scout[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 109, 0); x.openbw_key(0, 109, 0); x.openbw_render(0);
    const targetX = Number(scout[3]) + 320 - Number(camera[1]), targetY = Number(scout[4]) - 256 - Number(camera[2]);
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Original Scout flight uses normal synchronized movement input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 96; tick++) x.openbw_step();
    const moved = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[0] === scout[0]);
    assert.ok(moved && Math.hypot(Number(moved[3]) - Number(scout[3]), Number(moved[4]) - Number(scout[4])) > 64, 'The same original Scout flies through native movement without teleportation');
    console.log(`${mission.title} original Scout normal flight passed.`);
  }
  if (['zerg09', 'zerg10'].includes(missionId)) {
    const larva = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[1] === 'Larva' && unit[2] === '3');
    assert.ok(larva, 'Original Hatchery has a native Larva for paid player production');
    x.openbw_debug_select(Number(larva[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    x.openbw_key(1, 100, 0); x.openbw_key(0, 100, 0); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Larva morphing uses normal synchronized player input');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 600; tick++) x.openbw_step();
    const owned = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => unit[2] === '3');
    assert.equal(owned.filter(unit => unit[1] === 'Drone').length, missionId === 'zerg09' ? 5 : 4, 'Native player production adds one completed Drone');
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), missionId === 'zerg09' ? 700 : 950, 'Original minerals pay the normal fifty-mineral Drone cost without test funding');
    assert.equal(x.openbw_mission_countdown(), -1, 'Ordinary production cannot invent an objective countdown');
    console.log(`${mission.title} paid native Drone morph and original objective-gate isolation passed.`);
  }
  if (['zerg05', 'zerg06', 'zerg08'].includes(missionId)) {
    const kerrigan = human.find(unit => unit[1] === 'Infested Kerrigan');
    x.openbw_debug_select(Number(kerrigan[0]), 0); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /\tCloak\t/);
    assert.match(read(x.openbw_card()), /\tConsume\t/);
    if (missionId === 'zerg05') assert.doesNotMatch(read(x.openbw_card()), /Psionic Storm/, 'The original Amerigo mission disables Storm');
    else assert.match(read(x.openbw_card()), /Psionic Storm/, 'The original mission permits Storm');
    const energy = Number(read(x.openbw_card()).match(/Energy (\d+)/)[1]);
    for (const expected of ['Decloak', 'Cloak']) {
      x.openbw_out_clear(); x.openbw_key(1, 99, 0); x.openbw_key(0, 99, 0); x.openbw_render(0);
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'Kerrigan cloak and decloak use synchronized input');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
      for (let tick = 0; tick < 128; tick++) {
        x.openbw_step(); x.openbw_render(0);
        if (read(x.openbw_card()).includes(`\t${expected}\t`)) break;
      }
      assert.ok(read(x.openbw_card()).includes(`\t${expected}\t`), `Native Kerrigan state offers ${expected}: ${read(x.openbw_card())}`);
      if (expected === 'Decloak') assert.ok(Number(read(x.openbw_card()).match(/Energy (\d+)/)[1]) <= energy - 24, 'Original hero cloak charges the native twenty-five-energy cost');
    }
    if (['zerg06', 'zerg08'].includes(missionId)) {
      const storm = read(x.openbw_card()).trim().split('\n').map(line => line.split('\t')).find(line => line[1] === 'Psionic Storm');
      assert.ok(storm?.[0], 'Mission-enabled Storm has a usable native command-card hotkey');
      const beforeStorm = Number(read(x.openbw_card()).match(/Energy (\d+)/)[1]);
      const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
      x.openbw_out_clear(); x.openbw_key(1, storm[0].charCodeAt(0), 0); x.openbw_key(0, storm[0].charCodeAt(0), 0);
      const targetX = Number(kerrigan[3]) + 64 - Number(camera[1]), targetY = Number(kerrigan[4]) + 96 - Number(camera[2]);
      x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
      const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
      assert.ok(output.length > 0, 'Storm uses normal synchronized targeted-spell input');
      new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
      x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
      for (let tick = 0; tick < 96; tick++) x.openbw_step();
      x.openbw_render(0);
      assert.ok(Number(read(x.openbw_card()).match(/Energy (\d+)/)[1]) <= beforeStorm - 70, 'Native Psionic Storm pays its seventy-five-energy cost, allowing normal regeneration');
    }
    console.log(`${mission.title} original Kerrigan paid cloak/decloak and authored Storm availability controls passed.`);
  }
  if (missionId === 'zerg08') {
    const kerrigan = human.find(unit => unit[1] === 'Infested Kerrigan');
    const entrance = human.find(unit => unit[1] === 'Nydus Canal' && Number(unit[3]) === 3424 && Number(unit[4]) === 576);
    const exit = human.find(unit => unit[1] === 'Nydus Canal' && Number(unit[3]) === 3808 && Number(unit[4]) === 3776);
    assert.ok(kerrigan && entrance && exit, 'The original north/south canal pair and Kerrigan are present');
    x.openbw_debug_select(Number(kerrigan[0]), 0); x.openbw_render(0); x.openbw_out_clear();
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const targetX = Number(entrance[3]) - Number(camera[1]), targetY = Number(entrance[4]) - Number(camera[2]);
    x.openbw_mouse_button(1, 3, targetX, targetY, 1); x.openbw_mouse_button(0, 3, targetX, targetY, 1); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(output.length > 0, 'Normal Nydus right-click uses synchronized unit orders');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    let arrived = false;
    for (let tick = 0; tick < 400 && !arrived; tick++) {
      x.openbw_step();
      const current = read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).find(unit => unit[0] === kerrigan[0]);
      arrived = !!current && Math.hypot(Number(current[3]) - Number(exit[3]), Number(current[4]) - Number(exit[4])) < 160;
    }
    assert.ok(arrived, 'Native player orders move Kerrigan through the original linked Nydus pair');
    console.log('Eye for an Eye normal right-click Nydus transport through the source-linked pair passed.');
  }
  if (missionId === 'terran06') {
    const raynor = human.find(unit => unit[1] === 'Jim Raynor'), worker = human.find(unit => unit[1] === 'SCV');
    assert.ok(raynor && worker);
    x.openbw_debug_select(Number(worker[0]), 0); x.openbw_debug_select(Number(raynor[0]), 1); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /^Jim Raynor\t/, 'Hero Raynor has stable precedence over a first-selected SCV');
    assert.match(read(x.openbw_card()), /Mines 3/, 'Hero Raynor retains his innate mine-ammunition readout');
    assert.match(read(x.openbw_card()), /\tSpider Mines\t/);
    assert.equal(read(x.openbw_wires()).trim().split('\n').length, 2);
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    const left = Math.max(0, Number(raynor[3]) - 640), top = Math.max(0, Number(raynor[4]) - 400);
    x.openbw_pan(left - Number(camera[1]), top - Number(camera[2]));
    x.openbw_out_clear(); x.openbw_key(1, 105, 0); x.openbw_key(0, 105, 0); x.openbw_render(0);
    const targetX = Number(raynor[3]) + 64 - left, targetY = Number(raynor[4]) + 32 - top;
    x.openbw_mouse_button(1, 1, targetX, targetY, 1); x.openbw_mouse_button(0, 1, targetX, targetY, 1); x.openbw_render(0);
    const output = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.equal(output[2], 9); assert.equal(output[3], 2, 'Mine placement retains the visual group and lets native eligibility skip the SCV');
    const mineSelection = [output[4] | output[5] << 8, output[6] | output[7] << 8].sort((a, b) => a - b);
    assert.deepEqual(mineSelection, [Number(worker[0]), Number(raynor[0])].sort((a, b) => a - b));
    new Uint8Array(memory.buffer, x.openbw_in_ptr(output.length), output.length).set(output);
    x.openbw_apply(mission.humanSlot, output.length); x.openbw_out_clear();
    for (let tick = 0; tick < 240; tick++) x.openbw_step();
    x.openbw_render(0);
    assert.match(read(x.openbw_card()), /Mines 2/, 'Raynor places a real mine while the SCV remains selected');
    x.openbw_key(1, 0, 43); x.openbw_key(0, 0, 43); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /^SCV\t/, 'Tab exposes the selected worker without dropping Raynor');
    x.openbw_key(1, 98, 0); x.openbw_key(0, 98, 0); x.openbw_render(0);
    assert.match(read(x.openbw_card()), /\tBarracks\t/, 'Active SCV exposes Barracks construction in a mixed hero group');
    assert.equal(read(x.openbw_wires()).trim().split('\n').length, 2);
    x.openbw_key(1, 0, 41); x.openbw_key(0, 0, 41); x.openbw_render(0);
    console.log('Mixed Raynor/SCV precedence, real mine placement and worker Tab controls passed.');
  }
  if (missionId === 'terran01') {
    x.openbw_debug_select(Number(human.find(unit => unit[1] === 'SCV')[0]), 0);
    const buildChecks = [[1056, 1584], [864, 1744], [1120, 1584], [1216, 1584], [1056, 1904]].map(([mapX, mapY]) => ({mapX, mapY, flags: x.openbw_debug_build_check(111, mapX, mapY)}));
    assert.ok(buildChecks.every(check => check.flags & 1), 'Original mission permits SCVs to build Barracks');
    console.log('Campaign Barracks placement checks:', JSON.stringify(buildChecks));
  }
  if (missionId === 'terran02' && !recoveryTest) {
    const raynor = human.find(unit => unit[1] === 'Jim Raynor');
    const marine = human.find(unit => unit[1] === 'Marine');
    assert.ok(raynor && marine, 'Original owned hero and Marine voice fixture');
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    assert.ok(camera);
    x.openbw_pan(Number(raynor[3]) - 320 - Number(camera[1]), Number(raynor[4]) - 240 - Number(camera[2]));
    x.openbw_debug_select(Number(raynor[0]), 0);
    const move = () => {
      soundClockOffset += 100000000n;
      const start = soundPlays.length;
      x.openbw_key(1, 109, 0);
      x.openbw_key(0, 109, 0);
      x.openbw_render(0);
      x.openbw_mouse_button(1, 1, 400, 300, 1);
      x.openbw_mouse_button(0, 1, 400, 300, 1);
      x.openbw_render(0);
      return soundPlays.slice(start).map(play => play[0]);
    };
    const heroSounds = new Set();
    for (let count = 0; count != 16; ++count) for (const sound of move()) heroSounds.add(sound);
    assert.ok(heroSounds.size > 0, 'Raynor movement reaches native sound playback');
    x.openbw_debug_select(Number(marine[0]), 0);
    x.openbw_debug_select(Number(raynor[0]), 1);
    const mixedSounds = move();
    assert.ok(mixedSounds.length > 0, 'Mixed selection acknowledges movement');
    assert.ok(mixedSounds.every(sound => heroSounds.has(sound)), 'Raynor speaks when mixed with ordinary Marines');
    console.log('Campaign hero acknowledgement checks passed.');
    const commandCenter = human.find(unit => unit[1] === 'Command Center');
    assert.ok(commandCenter);
    let offScreen = false;
    for (const [horizontal, vertical] of [[0, 0], [2048, 0], [0, 2048], [2048, 2048]]) {
      const current = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
      x.openbw_pan(horizontal - Number(current[1]), vertical - Number(current[2]));
      const moved = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
      const outside = unit => Number(unit[3]) < Number(moved[1]) || Number(unit[3]) >= Number(moved[1]) + 1280 || Number(unit[4]) < Number(moved[2]) || Number(unit[4]) >= Number(moved[2]) + 800;
      if (outside(marine) && outside(commandCenter)) { offScreen = true; break; }
    }
    assert.ok(offScreen, 'Advisor fixture has off-screen unit and building');
    const damageAlert = (unit, life) => {
      for (let tick = 0; tick != 1801; ++tick) x.openbw_render(0);
      soundClockOffset += 100000000n;
      const start = soundPlays.length;
      x.openbw_debug_set_life(Number(unit[0]), life, -1);
      x.openbw_render(0);
      const played = soundPlays.slice(start).map(play => play[0]);
      assert.equal(played.length, 1, 'Off-screen damage emits one advisor clip');
      return played[0];
    };
    const forcesAlert = damageAlert(marine, 39);
    const baseAlert = damageAlert(commandCenter, 1499);
    assert.notEqual(forcesAlert, baseAlert, 'Field-unit and building attacks use different advisor clips');
    console.log('Campaign base/forces advisor checks passed.');
  }
  console.log(`Campaign original-trigger checks passed: ${events.length} events, ${events.filter(event => event[3] === 7).length} transmissions.`);
}

function testProtossSelection() {
  const read = readRecoveryString;
  const units = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => unit[2] === '0');
  const press = symbol => { x.openbw_key(1, symbol.charCodeAt(0), 0); x.openbw_key(0, symbol.charCodeAt(0), 0); x.openbw_render(0); };
  const applyQueued = () => {
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(bytes.length > 0);
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(0, bytes.length); x.openbw_out_clear();
    return bytes;
  };
  x.openbw_debug_resources(2000, 1000);
  const probe = units().find(unit => unit[1] === 'Probe');
  assert.ok(probe);
  const build = (type, label, width, height) => {
    x.openbw_debug_select(Number(probe[0]), 0); x.openbw_render(0);
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    let site = null;
    for (let tileY = Math.ceil((Number(camera[2]) + 64) / 32); tileY * 32 < Number(camera[2]) + 512 && !site; tileY++) {
      for (let tileX = Math.ceil((Number(camera[1]) + 160) / 32); tileX * 32 < Number(camera[1]) + 1120 && !site; tileX++) {
        const mapX = tileX * 32 + width * 16, mapY = tileY * 32 + height * 16;
        if ((x.openbw_debug_build_check(type, mapX, mapY) & 3) === 3) site = [mapX - Number(camera[1]), mapY - Number(camera[2])];
      }
    }
    assert.ok(site, `Legal native placement for ${label}`);
    press('b');
    const command = read(x.openbw_card()).split('\n').map(line => line.split('\t')).find(row => row[1] === label);
    assert.ok(command, `Probe command for ${label}`); press(command[0]);
    x.openbw_mouse_button(1, 1, ...site, 1); x.openbw_mouse_button(0, 1, ...site, 1); x.openbw_render(0); applyQueued();
    for (let tick = 0; tick < 3000; tick++) {
      x.openbw_step();
      if (tick % 16) continue;
      const building = units().find(unit => unit[1] === label);
      if (!building) continue;
      x.openbw_debug_select(Number(building[0]), 0); x.openbw_render(0);
      if (!/\tCancel\t/.test(read(x.openbw_card()))) return building;
    }
    assert.fail(`${label} completes through native Probe construction`);
  };
  build(156, 'Pylon', 2, 2);
  const gateway = build(160, 'Gateway', 4, 3);
  build(164, 'Cybernetics Core', 3, 2);
  const train = label => {
    x.openbw_debug_select(Number(gateway[0]), 0); x.openbw_render(0);
    const command = read(x.openbw_card()).split('\n').map(line => line.split('\t')).find(row => row[1] === label);
    assert.ok(command); press(command[0]); applyQueued();
    for (let tick = 0; tick < 1800; tick++) { x.openbw_step(); const unit = units().find(unit => unit[1] === label); if (unit) return unit; }
    assert.fail(`${label} completes through native Gateway production`);
  };
  const zealot = train('Zealot'), dragoon = train('Dragoon');
  x.openbw_debug_select(Number(probe[0]), 0); x.openbw_debug_select(Number(zealot[0]), 1); x.openbw_debug_select(Number(dragoon[0]), 1); x.openbw_render(0);
  assert.match(read(x.openbw_card()), /^Dragoon\t/, 'A more valuable Protoss unit takes stable default precedence');
  const tab = backwards => {
    if (backwards) x.openbw_key(1, 0, 225);
    x.openbw_key(1, 0, 43); x.openbw_key(0, 0, 43);
    if (backwards) x.openbw_key(0, 0, 225);
    x.openbw_render(0);
  };
  tab(false); assert.match(read(x.openbw_card()), /^Zealot\t/);
  tab(false); assert.match(read(x.openbw_card()), /^Probe\t/);
  press('b'); assert.match(read(x.openbw_card()), /\tGateway\t/, 'Tab exposes Probe building options inside a three-type group');
  x.openbw_key(1, 0, 41); x.openbw_key(0, 0, 41); x.openbw_render(0);
  tab(true); assert.match(read(x.openbw_card()), /^Zealot\t/, 'Shift+Tab reverses the three-type order');
  assert.equal(read(x.openbw_wires()).trim().split('\n').length, 3);
  x.openbw_out_clear(); press('m');
  x.openbw_mouse_button(1, 1, 900, 300, 1); x.openbw_mouse_button(0, 1, 900, 300, 1); x.openbw_render(0);
  const move = applyQueued();
  assert.equal(move[2], 9); assert.equal(move[3], 3, 'Generic movement still applies to every selected type');
  console.log('Protoss three-type precedence, forward/reverse Tab, Probe commands and whole-group movement passed.');
}

function testZergMorphs() {
  const read = readRecoveryString;
  const units = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t')).filter(unit => unit[2] === '0');
  const select = unit => { x.openbw_debug_select(Number(unit[0]), 0); x.openbw_render(0); };
  const rows = () => read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t'));
  const activate = (unit, prefix) => {
    if (unit) select(unit);
    const command = rows().find(fields => fields[10]?.startsWith(prefix));
    assert.ok(command, `Player command ${prefix} must appear on ${unit?.[1] ?? 'the active card'}: ${read(x.openbw_card())}`);
    assert.equal(command[2], '1', `${command[1]} is enabled after its prerequisites complete: ${JSON.stringify(command)}\n${read(x.openbw_debug_dump())}`);
    x.openbw_out_clear();
    assert.ok(activateCommand(x, command[10]) >= 0);
    x.openbw_render(0);
    return command;
  };
  const apply = () => {
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    assert.ok(bytes.length, 'A player action emits a synchronized command');
    new Uint8Array(memory.buffer, x.openbw_in_ptr(bytes.length), bytes.length).set(bytes);
    x.openbw_apply(0, bytes.length); x.openbw_out_clear();
  };
  const incompleteOrders = new Set(['41', '42', '43', '44', '45']);
  const completed = (id, label, budget = 3600, existing = new Set()) => {
    for (let tick = 0; tick < budget; tick++) {
      x.openbw_step();
      if (tick % 16) continue;
      const unit = units().find(unit => (!id || unit[0] === id) && unit[1] === label && !existing.has(unit[0]));
      if (!unit || incompleteOrders.has(unit[5])) continue;
      select(unit);
      if (!rows().some(fields => fields[1] === 'Cancel')) return unit;
    }
    assert.fail(`${label} completes through the player's native command: ${JSON.stringify(units())}\n${read(x.openbw_debug_dump())}`);
  };
  const build = (type, label, width, height) => {
    x.openbw_set_touch_controls(0);
    const worker = units().find(unit => unit[1] === 'Drone');
    assert.ok(worker, `Drone available to build ${label}`);
    const others = units().filter(unit => unit[1] === 'Drone' && unit[0] !== worker[0]);
    if (others.length) {
      select(others[0]);
      for (const other of others.slice(1)) x.openbw_debug_select(Number(other[0]), 1);
      x.openbw_render(0); activate(null, 'move:');
      x.openbw_mouse_button(1, 1, 96, 400, 1); x.openbw_mouse_button(0, 1, 96, 400, 1);
      x.openbw_render(0); apply();
      const moving = new Set(others.map(unit => unit[0]));
      for (let tick = 0; tick < 1200 && units().some(unit => moving.has(unit[0]) && unit[5] === '6'); tick++) x.openbw_step();
    }
    const existing = new Set(units().filter(unit => unit[1] === label).map(unit => unit[0]));
    activate(worker, 'build-menu:');
    if (!rows().some(fields => fields[10]?.startsWith(`build:${type}:`))) activate(worker, 'advanced-menu:');
    assert.ok(!rows().some(fields => [132, 133, 137, 144, 146].some(type => fields[10]?.startsWith(`build:${type}:`))),
      'Building morphs never appear in the Drone construction menu');
    activate(null, `build:${type}:`);
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    let site = null, nearest = Infinity;
    for (let vertical = Math.ceil(Number(camera[2]) / 32); vertical * 32 < Number(camera[2]) + 640; vertical++) {
      for (let horizontal = Math.ceil(Number(camera[1]) / 32); horizontal * 32 < Number(camera[1]) + 1120; horizontal++) {
        const worldX = horizontal * 32 + width * 16, worldY = vertical * 32 + height * 16;
        if ((x.openbw_debug_build_check(type, worldX, worldY) & 3) !== 3) continue;
        const distance = Math.hypot(worldX - Number(worker[3]), worldY - Number(worker[4]));
        if (distance < nearest) { nearest = distance; site = [worldX - Number(camera[1]), worldY - Number(camera[2])]; }
      }
    }
    assert.ok(site, `Legal native placement for ${label}`);
    x.openbw_mouse_button(1, 1, ...site, 1); x.openbw_mouse_button(0, 1, ...site, 1);
    x.openbw_render(0); apply();
    return completed(null, label, 3600, existing);
  };
  const resources = () => read(x.openbw_resources()).split('\t').slice(0, 2).map(Number);
  const morph = (producer, type, label, action = 'morph-building') => {
    for (const touch of [0, 1]) {
      x.openbw_set_touch_controls(touch); select(producer);
      assert.ok(rows().some(fields => fields[10]?.startsWith(`${action}:${type}:`) && fields[2] === '1'),
        `${label} appears enabled in ${touch ? 'touch' : 'desktop'} controls`);
    }
    const command = activate(producer, `${action}:${type}:`), before = resources();
    apply();
    const result = completed(producer[0], label);
    assert.equal(result[0], producer[0], 'Morphing preserves the original selected actor');
    assert.deepEqual(resources(), [before[0] - Number(command[4]), before[1] - Number(command[5])],
      `${label} pays exactly the mineral and gas price shown on its button`);
    return result;
  };
  const fromLarva = (type, label) => {
    let larva;
    for (let tick = 0; tick < 900 && !larva; tick++) { larva = units().find(unit => unit[1] === 'Larva'); if (!larva) x.openbw_step(); }
    assert.ok(larva, `Native Larva available for ${label}`);
    return morph(larva, type, label, 'morph');
  };
  x.openbw_set_touch_controls(0);
  x.openbw_debug_resources(20000, 20000);
  const hatchery = units().find(unit => unit[1] === 'Hatchery');
  assert.ok(hatchery);

  assert.ok(read(x.openbw_debug_units()).trim().split('\n').every(row => row.split('\t')[2] === '0'), 'Hatch warning fixture has no opponents');
  const larva = units().find(unit => unit[1] === 'Larva');
  assert.ok(larva);
  activate(larva, 'morph:41:'); apply();
  for (let tick = 0; tick < 16 && !units().some(unit => unit[0] === larva[0] && unit[1] === 'Egg'); tick++) x.openbw_step();
  const egg = units().find(unit => unit[0] === larva[0] && unit[1] === 'Egg');
  assert.ok(egg, 'Native Drone Egg is visible to the event poll before hatching');
  select(egg);
  const eggLife = Number(read(x.openbw_card()).match(/\tHP (\d+)\//)?.[1]);
  const originalCameraY = x.openbw_camera(1);
  x.openbw_pan(0, Number(egg[4]) < 1024 ? 2048 : -2048); x.openbw_render(0);
  assert.ok(Number(egg[4]) < x.openbw_camera(1) || Number(egg[4]) >= x.openbw_camera(1) + x.openbw_framebuffer_height(), 'The Egg is off screen');
  const soundStart = soundPlays.length;
  const drone = completed(egg[0], 'Drone', 600);
  const droneLife = Number(read(x.openbw_card()).match(/\tHP (\d+)\//)?.[1]);
  assert.ok(eggLife > droneLife && droneLife === 40, 'The same actor hatches at the Drone\'s normal full HP');
  const alertCount = () => Number(read(x.openbw_debug_dump()).match(/\nalerts=(\d+)\b/)?.[1]);
  assert.deepEqual({ pings: alertCount(), clips: soundPlays.length - soundStart }, { pings: 0, clips: 0 }, 'Hatching off screen must not send an attack ping or play the advisor');
  x.openbw_debug_set_life(Number(drone[0]), droneLife - 1, -1); x.openbw_render(0);
  assert.deepEqual({ pings: alertCount(), clips: soundPlays.length - soundStart }, { pings: 1, clips: 1 }, 'A real HP loss on the same Drone still sends both warnings');
  x.openbw_pan(0, originalCameraY - x.openbw_camera(1)); x.openbw_render(0);

  select(hatchery);
  assert.ok(!rows().some(fields => fields[10]?.startsWith('morph-building:132:') && fields[2] === '1'),
    'Lair cannot be enabled before the Spawning Pool');
  build(142, 'Spawning Pool', 3, 2);
  const lair = morph(hatchery, 132, 'Lair');
  select(lair);
  assert.ok(!rows().some(fields => fields[10]?.startsWith('morph-building:133:') && fields[2] === '1'),
    'Hive cannot be enabled before the Queens Nest');
  fromLarva(42, 'Overlord');
  for (let count = 0; count < 4; count++) fromLarva(41, 'Drone');
  const sunken = build(143, 'Creep Colony', 2, 2);
  morph(sunken, 146, 'Sunken Colony');
  build(139, 'Evolution Chamber', 3, 2);
  const spore = build(143, 'Creep Colony', 2, 2);
  morph(spore, 144, 'Spore Colony');
  build(138, "Queen's Nest", 3, 2);
  morph(lair, 133, 'Hive');
  const spire = build(141, 'Spire', 2, 2);
  morph(spire, 137, 'Greater Spire');
  morph(fromLarva(43, 'Mutalisk'), 44, 'Guardian', 'morph');
  morph(fromLarva(43, 'Mutalisk'), 62, 'Devourer', 'morph');
  const den = build(135, 'Hydralisk Den', 3, 2);
  const hydralisk = fromLarva(38, 'Hydralisk');
  select(hydralisk);
  assert.ok(!rows().some(fields => fields[10]?.startsWith('morph:103:') && fields[2] === '1'),
    'Lurker cannot be enabled before Lurker Aspect research');
  select(den);
  const research = rows().find(fields => fields[10]?.startsWith('research:') && fields[1].includes('Lurker'));
  assert.ok(research, 'Hydralisk Den offers normal Lurker Aspect research');
  activate(den, research[10]); apply(); completed(den[0], den[1]);
  morph(hydralisk, 103, 'Lurker', 'morph');
  console.log('Player controls, prerequisites, paid completion and identity passed for all five Zerg building morphs and Guardian/Devourer/Lurker in desktop and touch modes.');
}

function testCommands(groupMines = false) {
  const read = (pointer) => {
    const bytes = new Uint8Array(memory.buffer);
    let end = pointer;
    while (bytes[end]) end++;
    return new TextDecoder().decode(bytes.subarray(pointer, end));
  };
  assert.equal(read(x.openbw_map_name()), 'Weave v1', 'The menu receives the loaded map title rather than its filename');
  const units = () => read(x.openbw_debug_units()).trim().split('\n').map(line => line.split('\t'));
  const records = () => {
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len());
    const result = [];
    for (let offset = 0; offset < bytes.length;) {
      const length = bytes[offset] | bytes[offset + 1] << 8;
      offset += 2;
      result.push(Array.from(bytes.subarray(offset, offset + length)));
      offset += length;
    }
    return result;
  };
  const apply = () => {
    const bytes = new Uint8Array(memory.buffer, x.openbw_out_ptr(), x.openbw_out_len()).slice();
    const pointer = x.openbw_in_ptr(bytes.length);
    new Uint8Array(memory.buffer).set(bytes, pointer);
    x.openbw_apply(0, bytes.length);
    x.openbw_out_clear();
  };
  const press = (symbol, scancode = 0) => {
    x.openbw_key(1, symbol, scancode);
    x.openbw_key(0, symbol, scancode);
  };
  const worker = units().find(unit => unit[1] === 'SCV');
  const building = units().find(unit => unit[1] === 'Command Center');
  assert.ok(worker && building);
  x.openbw_debug_select(Number(worker[0]), 0);
  x.openbw_mouse_move(-1, -1);
  x.openbw_render(0);

  x.openbw_set_touch_controls(1);
  const mobileCard = read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t'));
  assert.deepEqual(mobileCard.map(command => command[1]), ['Move', 'Attack', 'Build', 'Stop']);
  assert.equal(mobileCard.find(command => command[1] === 'Stop')[2], '0');
  press(98);
  x.openbw_render(0);
  const mobileBuildings = read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t'));
  assert.ok(mobileBuildings.length > 0);
  assert.ok(mobileBuildings.every(command => command[2] === '1'));
  assert.ok(mobileBuildings.find(command => command[1] === 'Supply Depot'));
  assert.equal(mobileBuildings.some(command => command[1] === 'Factory'), false);
  assert.equal(mobileBuildings.find(command => command[1] === 'Supply Depot')[6], '0');
  press(0, 41);
  x.openbw_render(0);
  x.openbw_set_touch_controls(0);

  x.openbw_debug_select(Number(building[0]), 0);
  assert.match(read(x.openbw_card()), /Comsat Station/);
  x.openbw_set_touch_controls(1);
  x.openbw_debug_resources(0, 0);
  x.openbw_render(0);
  const mobileProducer = read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t'));
  assert.equal(mobileProducer.some(command => command[1] === 'Comsat Station'), false);
  assert.equal(mobileProducer.some(command => command[1] === 'Nuclear Silo'), false);
  assert.equal(mobileProducer.find(command => command[1] === 'SCV')[2], '1');
  assert.equal(mobileProducer.find(command => command[1] === 'SCV')[6], '0');
  x.openbw_debug_resources(50, 0);
  x.openbw_set_touch_controls(0);
  x.openbw_debug_select(Number(worker[0]), 0);

  for (const releaseBeforeClick of [false, true]) {
    x.openbw_out_clear();
    x.openbw_key(1, 97, 4);
    if (releaseBeforeClick) x.openbw_key(0, 97, 4);
    x.openbw_mouse_button(1, 1, 500, 350, 1);
    x.openbw_mouse_button(0, 1, 500, 350, 1);
    if (!releaseBeforeClick) x.openbw_key(0, 97, 4);
    x.openbw_render(0);
    assert.equal(records().find(record => record[0] === 21)?.[9], 14, 'Immediate A and ground click must issue AttackMove, not Move, without an intervening render');
  }

  for (const [before, after] of [[0, 1], [1, 0]]) {
    x.openbw_set_touch_controls(before);
    x.openbw_out_clear();
    x.openbw_mouse_move(500, 350);
    press(97);
    x.openbw_render(0);
    assert.ok([1, 4].includes(x.openbw_cursor()), 'Attack key arms a target before switching pointer mode');
    x.openbw_set_touch_controls(after);
    assert.ok([1, 4].includes(x.openbw_cursor()), 'Pointer mode changes must preserve a pending Attack target');
    x.openbw_mouse_button(1, 1, 500, 350, 1);
    x.openbw_mouse_button(0, 1, 500, 350, 1);
    x.openbw_render(0);
    assert.equal(records().find(record => record[0] === 21)?.[9], 14, 'The first click after a pointer-mode change must issue AttackMove, not Move');
  }
  x.openbw_set_touch_controls(0);
  x.openbw_out_clear();

  for (const shift of [225, 229]) {
    for (const releaseBeforeRender of [false, true]) {
      x.openbw_out_clear();
      x.openbw_key(1, 0, shift);
      press(104, 11);
      if (releaseBeforeRender) x.openbw_key(0, 0, shift);
      x.openbw_render(0);
      assert.deepEqual(records().find(record => record[0] === 43), [43, 1]);
      if (!releaseBeforeRender) {
        x.openbw_key(0, 0, shift);
        x.openbw_render(0);
      }
    }
  }
  x.openbw_out_clear();
  press(104, 11);
  x.openbw_render(0);
  assert.deepEqual(records().find(record => record[0] === 43), [43, 0]);

  x.openbw_out_clear();
  x.openbw_key(1, 0, 225);
  x.openbw_mouse_button(1, 3, 200, 100, 1);
  x.openbw_mouse_button(0, 3, 200, 100, 1);
  x.openbw_key(0, 0, 225);
  x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 20)?.at(-1), 1);

  x.openbw_key(1, 0, 224);
  press(49, 30);
  x.openbw_key(0, 0, 224);
  x.openbw_render(0);
  x.openbw_debug_select(Number(building[0]), 0);
  press(49, 30);
  x.openbw_render(0);
  assert.match(read(x.openbw_debug_dump()), /unit=SCV owner=0/);

  x.openbw_out_clear();
  press(98);
  x.openbw_render(0);
  assert.equal(read(x.openbw_card()).split('\t')[0], 'Build');
  press(0, 41);
  x.openbw_render(0);
  assert.equal(records().length, 0);
  assert.equal(read(x.openbw_card()).split('\t')[0], 'SCV');

  x.openbw_debug_select(Number(building[0]), 0);
  x.openbw_debug_resources(1000, 1000);
  for (let index = 0; index < 3; index++) press(115, 22);
  x.openbw_render(0);
  apply();
  for (let frame = 0; frame < 60; frame++) x.openbw_step();
  x.openbw_render(0);
  const before = read(x.openbw_status()).split('\t');
  const progress = Number(before[0]);
  assert.equal(before.length - 1, 3);
  assert.ok(progress > 0);
  for (const slot of [2, 1, 0]) {
    press(0, 41);
    x.openbw_render(0);
    assert.deepEqual(records().find(record => record[0] === 32), [32, slot, 0]);
    apply();
    x.openbw_render(0);
    const status = read(x.openbw_status());
    assert.equal(status ? status.split('\t').length - 1 : 0, slot);
    if (slot) assert.equal(Number(status.split('\t')[0]), progress);
    assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 1000 - slot * 50);
  }

  const word = value => [value & 255, value >> 8 & 255];
  const send = (unit, command) => {
    const bytes = Uint8Array.from([[9, 1, ...word(Number(unit[0]))], command]
      .flatMap(record => [...word(record.length), ...record]));
    const pointer = x.openbw_in_ptr(bytes.length);
    new Uint8Array(memory.buffer).set(bytes, pointer);
    x.openbw_apply(0, bytes.length);
  };
  const advance = (frames) => {
    for (let frame = 0; frame < frames; frame++) x.openbw_step();
  };
  const buildNearBase = (type, name) => {
    for (const [offsetX, offsetY] of [[160, 96], [-160, 96], [160, -96], [-160, -96],
                                    [256, 0], [-256, 0], [0, 192], [0, -192],
                                    [320, 96], [-320, 96], [320, -96], [-320, -96],
                                    [160, 256], [-160, 256], [160, -256], [-160, -256]]) {
      const tileX = Math.round((Number(building[3]) + offsetX - 64) / 32);
      const tileY = Math.round((Number(building[4]) + offsetY - 48) / 32);
      if (tileX < 0 || tileY < 0 || tileX + 4 > x.openbw_map_w() || tileY + 3 > x.openbw_map_h()) continue;
      send(worker, [12, 30, ...word(tileX), ...word(tileY), ...word(type)]);
      advance(2400);
      const placed = units().find(unit => unit[1] === name);
      if (placed) return placed;
    }
    x.openbw_debug_select(Number(worker[0]), 0);
    assert.fail(`Could not construct ${name}: ${read(x.openbw_resources())}\n${read(x.openbw_debug_dump())}\n${read(x.openbw_debug_units())}`);
  };

  x.openbw_debug_resources(10000, 10000);
  const barracks = buildNearBase(111, 'Barracks');
  x.openbw_debug_select(Number(barracks[0]), 0);
  press(109);
  press(109);
  x.openbw_render(0);
  apply();
  advance(60);
  x.openbw_render(0);
  assert.equal(read(x.openbw_status()).split('\t').length - 1, 2);
  for (const slot of [1, 0]) {
    press(0, 41);
    x.openbw_render(0);
    assert.deepEqual(records().find(record => record[0] === 32), [32, slot, 0]);
    apply();
    x.openbw_render(0);
    const status = read(x.openbw_status());
    assert.equal(status ? status.split('\t').length - 1 : 0, slot);
  }

  const factory = buildNearBase(113, 'Factory');
  x.openbw_set_touch_controls(1);
  x.openbw_debug_select(Number(factory[0]), 0); x.openbw_render(0);
  const addonCommand = read(x.openbw_card()).split('\n').map(line => line.split('\t')).find(fields => fields[1] === 'Machine Shop');
  assert.ok(addonCommand);
  assert.ok(activateCommand(x, addonCommand[10]) >= 0);
  assert.equal(x.openbw_placement_flags() & 3, 3, 'Addon placement always identifies itself for outline dragging');
  press(0, 41); x.openbw_render(0);
  assert.equal(x.openbw_placement_flags(), 0, 'Cancelling an addon clears its placement mode');
  x.openbw_set_touch_controls(0);
  const addonX = (Number(factory[3]) - 64) / 32 + 4;
  const addonY = (Number(factory[4]) - 48) / 32 + 1;
  send(factory, [12, 36, ...word(addonX), ...word(addonY), ...word(120)]);
  advance(1200);
  const shop = units().find(unit => unit[1] === 'Machine Shop');
  assert.ok(shop, 'Machine Shop must complete before training a tank');
  x.openbw_debug_select(Number(shop[0]), 0);
  x.openbw_render(0);
  const siegeResearch = read(x.openbw_card()).split('\n').map(line => line.split('\t'))
    .find(fields => fields[10]?.startsWith('research:228:5:'));
  assert.ok(siegeResearch, `Machine Shop offers Siege Mode research: ${read(x.openbw_card())}`);
  const siegeResearchIcon = Number(siegeResearch[3]);
  send(shop, [48, 5]);
  send(factory, [31, 5, 0]);
  advance(2400);
  const tank = units().find(unit => unit[1] === 'Siege Tank');
  assert.ok(tank, 'Factory must train a tank');
  x.openbw_debug_select(Number(tank[0]), 0);
  x.openbw_render(0);
  assert.match(read(x.openbw_card()), /\no\tSiege Mode\t1/);
  const tankModeIcon = Number(read(x.openbw_card()).split('\n').map(line => line.split('\t'))
    .find(fields => fields[1] === 'Siege Mode')[3]);
  assert.equal(tankModeIcon, siegeResearchIcon, 'Tank deployment uses the original Siege Mode artwork');
  const commandIconPixels = icon => {
    const pointer = x.openbw_command_icon(icon);
    assert.ok(pointer, `Command icon ${icon} exists`);
    return new Uint8Array(memory.buffer, pointer, x.openbw_icon_w() * x.openbw_icon_h() * 4).slice();
  };
  const tankModePixels = commandIconPixels(tankModeIcon);
  const targetX = Number(tank[3]) + (Number(tank[3]) < 1024 ? 160 : -160);
  send(tank, [21, ...word(targetX), ...word(Number(tank[4])), 0, 0, 228, 0, 6, 0]);
  assert.match(read(x.openbw_debug_dump()), /order=6 /);
  x.openbw_out_clear();
  x.openbw_key(1, 0, 225);
  press(111, 18);
  x.openbw_key(0, 0, 225);
  x.openbw_render(0);
  assert.deepEqual(records().find(record => record[0] === 38), [38, 1]);
  apply();
  assert.match(read(x.openbw_debug_dump()), /order=6 /, 'Queued Siege Mode must not interrupt Move');
  advance(2400);
  x.openbw_render(0);
  assert.match(read(x.openbw_card()), /\no\tTank Mode\t1/, 'Tank must siege after finishing Move');
  const siegeModeIcon = Number(read(x.openbw_card()).split('\n').map(line => line.split('\t'))
    .find(fields => fields[1] === 'Tank Mode')[3]);
  assert.notEqual(siegeModeIcon, tankModeIcon, 'Sieging changes the command icon frame');
  assert.notDeepEqual(commandIconPixels(siegeModeIcon), tankModePixels, 'Unsiege artwork differs from the Siege icon');
  for (const [opcode, queued, expectedOrder] of [[37, 0, 99], [38, 1, 98], [37, 1, 99]]) {
    x.openbw_out_clear();
    x.openbw_key(queued, 0, 225);
    press(111, 18);
    x.openbw_key(0, 0, 225);
    x.openbw_render(0);
    assert.deepEqual(records().find(record => record[0] === opcode), [opcode, queued]);
    apply();
    assert.match(read(x.openbw_debug_dump()), new RegExp(`order=${expectedOrder} `));
    advance(240);
    x.openbw_render(0);
  }
  send(tank, [21, ...word(Number(tank[3])), ...word(Number(tank[4])), 0, 0, 228, 0, 6, 0]);
  assert.match(read(x.openbw_debug_dump()), /order=6 /);
  x.openbw_out_clear();
  press(111, 18);
  x.openbw_render(0);
  assert.deepEqual(records().find(record => record[0] === 38), [38, 0]);
  apply();
  assert.match(read(x.openbw_debug_dump()), /order=98 /, 'Unmodified O must still interrupt Move');

  if (groupMines) {
    x.openbw_debug_resources(1000, 1000);
    buildNearBase(109, 'Supply Depot');
  }
  for (let count = 0; count < (groupMines ? 3 : 1); count++) send(factory, [31, 2, 0]);
  advance(groupMines ? 2400 : 1200);
  const groupedVultures = units().filter(unit => unit[1] === 'Vulture').sort((left, right) => Number(left[0]) - Number(right[0]));
  assert.equal(groupedVultures.length, groupMines ? 3 : 1, 'Factory completes paid Vulture production with sufficient native supply');
  let vulture = groupedVultures[0];
  x.openbw_set_touch_controls(1);
  x.openbw_debug_select(Number(vulture[0]), 0);
  assert.equal(read(x.openbw_card()).includes('Spider Mines'), false, 'Mines require research');
  assert.match(read(x.openbw_card()), /Patrol/);
  assert.doesNotMatch(read(x.openbw_card()), /Mines \d+/, 'Unresearched mines do not appear in the selected Vulture status');
  send(shop, [48, 3]);
  advance(2400);
  x.openbw_render(0);
  assert.match(read(x.openbw_card()), /Mines 3/, 'Paid Spider Mines research reveals the existing ammunition');
  if (groupMines) {
    send(vulture, [21, ...word(Number(vulture[3]) + 160), ...word(Number(vulture[4]) + 160), 0, 0, 228, 0, 6, 0]);
    advance(320);
    vulture = units().find(unit => unit[0] === vulture[0]);
  }
  x.openbw_key(1, 0, 224);
  press(56, 37);
  x.openbw_key(0, 0, 224);
  x.openbw_render(0);
  press(56, 37);
  x.openbw_render(0);
  press(56, 37);
  x.openbw_render(0);
  const vultureScreenX = Number(vulture[3]) - Math.max(0, Math.min(Number(vulture[3]) - 640, x.openbw_map_w() * 32 - 1280));
  const vultureScreenY = Number(vulture[4]) - Math.max(0, Math.min(Number(vulture[4]) - 400, x.openbw_map_h() * 32 - 800));
  for (const remaining of [2, 1, 0]) {
    const mineCommand = read(x.openbw_card()).split('\n').map(line => line.split('\t'))
      .find(command => command[1] === 'Spider Mines');
    assert.ok(mineCommand);
    assert.equal(mineCommand[2], '1');
    assert.equal(mineCommand[3], '243');
    x.openbw_out_clear();
    press(mineCommand[0].charCodeAt(0));
    x.openbw_mouse_move(vultureScreenX, vultureScreenY);
    x.openbw_mouse_button(1, 1, vultureScreenX, vultureScreenY, 1);
    x.openbw_mouse_button(0, 1, vultureScreenX, vultureScreenY, 1);
    x.openbw_render(0);
    const mineOrder = records().find(record => record[0] === 21);
    assert.ok(mineOrder);
    assert.equal(mineOrder[9], 132);
    assert.equal(mineOrder[5] | mineOrder[6] << 8, 0, 'Spider Mines must target the ground');
    apply();
    advance(96);
    x.openbw_render(0);
    assert.match(read(x.openbw_card()), new RegExp(`Mines ${remaining}`));
    assert.equal(units().filter(unit => unit[1] === 'Vulture Spider Mine').length, 3 - remaining);
  }
  assert.equal(read(x.openbw_card()).includes('Spider Mines'), false, 'No mine-laying command remains after ammo is exhausted');
  x.openbw_out_clear();
  x.openbw_key(1, 0, 225);
  press(112);
  x.openbw_mouse_button(1, 1, vultureScreenX + 32, vultureScreenY, 1);
  x.openbw_mouse_button(0, 1, vultureScreenX + 32, vultureScreenY, 1);
  x.openbw_key(0, 0, 225);
  x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 21).at(-1), 1, 'Mobile combat Patrol must support queuing');
  x.openbw_out_clear();
  if (groupMines) {
    const armed = groupedVultures.filter(unit => unit[0] !== vulture[0]);
    const selectMines = selection => {
      selection.forEach((unit, index) => x.openbw_debug_select(Number(unit[0]), index ? 1 : 0));
      x.openbw_render(0);
    };
    const mineAmmo = unit => {
      selectMines([unit]);
      return Number(read(x.openbw_card()).match(/\bMines (\d+)/)?.[1]);
    };
    const mineCount = () => units().filter(unit => unit[1] === 'Vulture Spider Mine').length;
    const clickMine = (pos, queued) => {
      const command = read(x.openbw_card()).split('\n').map(line => line.split('\t')).find(row => row[1] === 'Spider Mines');
      assert.ok(command, 'A selected armed Vulture keeps the group mine command available');
      const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
      const screenX = pos[0] - Number(camera[1]), screenY = pos[1] - Number(camera[2]);
      x.openbw_out_clear();
      if (queued) x.openbw_key(1, 0, 225);
      press(command[0].charCodeAt(0));
      x.openbw_mouse_button(1, 1, screenX, screenY, 1); x.openbw_mouse_button(0, 1, screenX, screenY, 1);
      if (queued) x.openbw_key(0, 0, 225);
      x.openbw_render(0);
      const order = records().find(record => record[0] === 21);
      assert.ok(order); assert.equal(order[9], 132); assert.equal(order[10], queued ? 1 : 0);
      return records().find(record => record[0] === 9);
    };
    const mineSite = [Number(armed[0][3]), Number(armed[0][4])];
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    x.openbw_pan(Math.max(0, mineSite[0] - 640) - Number(camera[1]), Math.max(0, mineSite[1] - 400) - Number(camera[2]));
    selectMines([armed[0]]); clickMine(mineSite, false); apply(); advance(160);
    assert.deepEqual(groupedVultures.map(mineAmmo), [0, 2, 3], 'The group has an empty primary and unequal remaining ammunition');
    const group = [vulture, ...armed];
    for (const [index, touch, increment] of [[0, 0, 2], [1, 1, 2], [2, 0, 1]]) {
      x.openbw_set_touch_controls(touch);
      if (index === 1) {
        const move = [21, ...word(mineSite[0] + 96), ...word(mineSite[1] + 160), 0, 0, 228, 0, 6, 0];
        for (const unit of groupedVultures) send(unit, move);
      }
      selectMines(group);
      assert.match(read(x.openbw_card()), /^Vulture\t[^\n]*Mines 0/, 'The exhausted primary stays selected while armed group members can lay mines');
      const before = mineCount();
      const selection = clickMine(mineSite, index === 1);
      assert.equal(selection[1], group.length);
      const selectedIds = Array.from({ length: selection[1] }, (_, i) => selection[2 + i * 2] | selection[3 + i * 2] << 8);
      assert.deepEqual(selectedIds.sort((a, b) => a - b), group.map(unit => Number(unit[0])).sort((a, b) => a - b));
      apply();
      if (index === 1) for (const unit of armed) {
        selectMines([unit]); assert.match(read(x.openbw_debug_dump()), /order=132 /, 'Classic PlaceMine is non-queueable and interrupts Move even when Shift is forwarded');
      }
      advance(320);
      assert.equal(mineCount(), before + increment, 'Each mine command creates one native mine per eligible selected Vulture, not one per group');
      assert.deepEqual(groupedVultures.map(mineAmmo), index === 0 ? [0, 1, 2] : index === 1 ? [0, 0, 1] : [0, 0, 0]);
      selectMines(group);
      assert.equal(read(x.openbw_wires()).trim().split('\n').length, group.length, 'Mine orders preserve the entire visual selection');
    }
    assert.equal(read(x.openbw_card()).includes('Spider Mines'), false, 'The group command disappears only when all selected Vultures are exhausted');
    assert.equal(mineCount(), 9, 'All three Vultures can use all nine original mines');
    console.log('Classic group mine placement, empty-primary fallback, unequal ammunition and native non-queueable Shift behavior passed.');
    return;
  }
  x.openbw_out_clear();
  x.openbw_set_touch_controls(1);
  x.openbw_debug_select(Number(worker[0]), 0);
  assert.equal(read(x.openbw_card()).includes('Patrol'), false);
  x.openbw_set_touch_controls(0);
  x.openbw_mouse_move(-1, -1);
  x.openbw_render(0);

  x.openbw_debug_resources(20000, 20000);
  buildNearBase(112, 'Academy');
  buildNearBase(114, 'Starport');
  const science = buildNearBase(116, 'Science Facility');
  const covertX = (Number(science[3]) + 48) / 32;
  const covertY = (Number(science[4]) - 32) / 32;
  send(science, [12, 36, ...word(covertX), ...word(covertY), ...word(117)]);
  advance(1200);
  assert.ok(units().find(unit => unit[1] === 'Covert Ops'), 'Covert Ops must complete before training a Ghost');
  const siloX = (Number(building[3]) + 64) / 32;
  const siloY = (Number(building[4]) - 16) / 32;
  send(building, [12, 36, ...word(siloX), ...word(siloY), ...word(108)]);
  advance(1200);
  const silo = units().find(unit => unit[1] === 'Nuclear Silo');
  assert.ok(silo, 'Command Center must construct a Nuclear Silo');
  send(barracks, [31, 1, 0]);
  advance(1200);
  const ghost = units().find(unit => unit[1] === 'Ghost');
  assert.ok(ghost, 'Barracks must train a Ghost');
  x.openbw_debug_select(Number(ghost[0]), 0);
  x.openbw_render(0);
  assert.equal(read(x.openbw_card()).includes('Nuclear Strike'), false);

  buildNearBase(109, 'Supply Depot');
  send(silo, [31, 14, 0]);
  advance(2400);
  assert.ok(units().find(unit => unit[1] === 'Nuclear Missile'), 'Silo must complete a nuclear missile');
  x.openbw_debug_select(Number(ghost[0]), 0);
  x.openbw_render(0);
  const strike = read(x.openbw_card()).split('\n').map(line => line.split('\t'))
    .find(command => command[1] === 'Nuclear Strike');
  assert.ok(strike, 'A completed missile must enable Nuclear Strike');
  assert.equal(strike[2], '1');
  assert.equal(strike[3], '311');
  const icon = x.openbw_command_icon(Number(strike[3]));
  assert.ok(icon);
  assert.equal(x.openbw_icon_w(), 36);
  assert.equal(x.openbw_icon_h(), 34);
  const pixels = new Uint8Array(memory.buffer, icon, 36 * 34 * 4);
  assert.ok(pixels.some((value, index) => index % 4 === 3 ? value > 0 : false), 'Nuclear Strike icon must not be blank');
  const beforeRender = x.openbw_frame();
  for (let frame = 0; frame < 8; frame++) {
    x.openbw_step();
    x.openbw_render(frame);
  }
  assert.equal(x.openbw_frame(), beforeRender + 8);
  x.openbw_out_clear();
  press(110, 17);
  x.openbw_render(0);
  assert.equal(x.openbw_cursor(), 1, 'Nuclear Strike must enter targeting mode');
  press(0, 41);
  x.openbw_render(0);
  assert.equal(x.openbw_cursor(), 0);
  assert.equal(records().length, 0);
  x.openbw_debug_select(Number(worker[0]), 0);
  x.openbw_debug_select(Number(ghost[0]), 0);
  x.openbw_render(0);
  assert.match(read(x.openbw_card()), /Nuclear Strike/);

  const armyTap = [[1000, 200], [1000, 400], [800, 200], [400, 200]].find(point => {
    x.openbw_mouse_move(...point); x.openbw_render(0);
    return x.openbw_cursor() === 0;
  });
  assert.ok(armyTap, 'Empty map ground for the implicit army order');
  const vultureForTap = units().find(unit => unit[1] === 'Vulture' && unit[2] === '0');
  assert.ok(vultureForTap, 'A second mobile attacker is available');
  x.openbw_debug_select(Number(vultureForTap[0]), 1);
  x.openbw_out_clear();
  assert.equal(x.openbw_touch_attack_move_available(), 0);
  assert.equal(x.openbw_touch_attack_move(...armyTap, 0), 0, 'Mouse mode cannot issue the implicit army order');
  x.openbw_set_touch_controls(1);
  assert.equal(x.openbw_touch_attack_move_available(), 1, 'A mobile army gets the explicit Move slot');
  for (const queued of [0, 1]) {
    x.openbw_out_clear();
    assert.equal(x.openbw_touch_attack_move(...armyTap, queued), 1);
    assert.equal(records().find(record => record[0] === 9)?.[1], 2, 'The ground tap retains both attackers');
    const attackMove = records().find(record => record[0] === 21);
    assert.equal(attackMove?.[9], 14, 'An opted-in army tap emits AttackMove');
    assert.equal(attackMove[10], queued, 'An opted-in army tap respects queueing');
  }
  x.openbw_debug_select(Number(ghost[0]), 0);
  x.openbw_debug_select(Number(worker[0]), 1);
  x.openbw_out_clear();
  assert.equal(x.openbw_touch_attack_move_available(), 0, 'The same eligibility determines movement and visibility');
  assert.equal(x.openbw_touch_attack_move(...armyTap, 0), 0, 'An army including a worker keeps contextual movement');
  assert.equal(x.openbw_out_len(), 0);
  for (const queued of [false, true]) {
    x.openbw_out_clear();
    x.openbw_key(queued ? 1 : 0, 0, 225);
    press(97);
    x.openbw_render(0);
    let point;
    for (const [screenX, screenY] of [[1000, 200], [1000, 400], [800, 200], [400, 200]]) {
      x.openbw_mouse_move(screenX, screenY);
      x.openbw_render(0);
      if (x.openbw_cursor() === 1) { point = [screenX, screenY]; break; }
    }
    assert.ok(point, 'Empty ground for grouped Attack');
    assert.equal(x.openbw_touch_button(...point), 1, 'Armed Attack must not become a contextual touch order');
    x.openbw_mouse_button(1, 1, ...point, 1);
    x.openbw_mouse_button(0, 1, ...point, 1);
    x.openbw_render(0);
    assert.equal(records().find(record => record[0] === 9)?.[1], 2, 'Attack retains the selected unit group');
    const attack = records().find(record => record[0] === 21);
    assert.equal(attack?.[9], 14, 'Grouped mobile Attack emits AttackMove rather than Move');
    assert.equal(attack[10], Number(queued), 'Grouped Attack preserves ordinary versus queued ordering');
    x.openbw_key(0, 0, 225);
    x.openbw_render(0);
  }
  x.openbw_debug_select(Number(ghost[0]), 0);
  x.openbw_out_clear();
  const combatCommands = read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t')[1]);
  assert.ok(combatCommands.includes('Hold'));
  assert.equal(combatCommands.includes('Patrol'), true);
  x.openbw_debug_select(Number(worker[0]), 0);
  send(worker, [21, ...word(Number(worker[3]) + 64), ...word(Number(worker[4])), 0, 0, 228, 0, 6, 0]);
  x.openbw_render(0);
  assert.equal(read(x.openbw_card()).split('\n').map(line => line.split('\t'))
    .find(command => command[1] === 'Stop')[2], '1');
  press(98);
  x.openbw_render(0);
  const unlocked = read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t'));
  assert.ok(unlocked.find(command => command[1] === 'Factory'));
  assert.ok(unlocked.find(command => command[1] === 'Science Facility'));
  assert.ok(unlocked.every(command => command[2] === '1'));
  press(0, 41);
  x.openbw_render(0);

  x.openbw_debug_select(Number(building[0]), 0);
  x.openbw_key(1, 0, 224);
  press(57, 38);
  x.openbw_key(0, 0, 224);
  x.openbw_render(0);
  press(57, 38);
  x.openbw_render(0);
  press(57, 38);
  x.openbw_render(0);
  x.openbw_debug_set_life(Number(building[0]), 1000, -1);
  x.openbw_debug_select(Number(worker[0]), 0);
  const buildingScreenX = Number(building[3]) - Math.max(0, Math.min(Number(building[3]) - 640, x.openbw_map_w() * 32 - 1280));
  const buildingScreenY = Number(building[4]) - Math.max(0, Math.min(Number(building[4]) - 400, x.openbw_map_h() * 32 - 800));
  x.openbw_debug_select(Number(ghost[0]), 0);
  assert.equal(x.openbw_touch_button(buildingScreenX, buildingScreenY), 1, 'Without an SCV, a friendly damaged building remains selectable');
  x.openbw_debug_select(Number(worker[0]), 1);
  assert.equal(x.openbw_touch_button(buildingScreenX, buildingScreenY), 3, 'A mixed group containing an SCV retains repair-first tapping');
  x.openbw_debug_select(Number(worker[0]), 0);
  assert.equal(x.openbw_touch_button(buildingScreenX, buildingScreenY), 3, 'SCV tap must repair a damaged friendly mechanical target before selecting it');
  x.openbw_out_clear();
  const repairButton = x.openbw_touch_button(buildingScreenX, buildingScreenY);
  x.openbw_mouse_button(1, repairButton, buildingScreenX, buildingScreenY, 1);
  x.openbw_mouse_button(0, repairButton, buildingScreenX, buildingScreenY, 1);
  x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 21)?.[9], 34, 'A plain SCV tap must emit the native Repair order');
  const targetBuilding = (symbol, shift = false) => {
    x.openbw_out_clear();
    x.openbw_key(shift ? 1 : 0, 0, 225);
    press(symbol);
    x.openbw_mouse_move(buildingScreenX, buildingScreenY);
    x.openbw_mouse_button(1, 1, buildingScreenX, buildingScreenY, 1);
    x.openbw_mouse_button(0, 1, buildingScreenX, buildingScreenY, 1);
    x.openbw_render(0);
    x.openbw_key(0, 0, 225);
    x.openbw_render(0);
    const order = records().find(record => record[0] === 21);
    assert.ok(order);
    assert.equal(order[5] | order[6] << 8, Number(building[0]));
    return order;
  };
  const repair = targetBuilding(109, true);
  assert.equal(repair[9], 34, 'Mobile Move must repair a damaged friendly mechanical building');
  assert.equal(repair[10], 1, 'Smart repair must preserve queueing');
  assert.equal(targetBuilding(97)[9], 8, 'Explicit Attack must not become Repair');
  x.openbw_out_clear();
  x.openbw_mouse_button(1, 3, buildingScreenX, buildingScreenY, 1);
  x.openbw_mouse_button(0, 3, buildingScreenX, buildingScreenY, 1);
  x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 21)[9], 34, 'Default mobile orders must retain smart repair without a Move button');
  x.openbw_debug_set_life(Number(building[0]), 1500, -1);
  assert.equal(x.openbw_touch_button(buildingScreenX, buildingScreenY), 1, 'Healthy friendly targets remain selectable with an SCV selected');
  x.openbw_out_clear();
  press(109);
  x.openbw_mouse_button(1, 1, buildingScreenX, buildingScreenY, 1);
  x.openbw_mouse_button(0, 1, buildingScreenX, buildingScreenY, 1);
  x.openbw_render(0);
  const contextual = records().find(record => record[0] === 20);
  assert.ok(contextual, 'Healthy targets must use the normal contextual-order path');
  assert.equal(contextual[5] | contextual[6] << 8, Number(building[0]));
  x.openbw_debug_set_life(Number(building[0]), 1000, -1);
  x.openbw_set_touch_controls(0);
  assert.notEqual(targetBuilding(109)[9], 34, 'Desktop Move must not become smart repair');
  assert.match(read(x.openbw_card()), /Patrol/);
  assert.match(read(x.openbw_card()), /Advanced/);

  x.openbw_set_touch_controls(1);
  x.openbw_debug_resources(10000, 10000);
  x.openbw_out_clear();
  const commandRows = () => read(x.openbw_card()).split('\n').slice(1).map(line => line.split('\t'));
  const chooseDepot = () => {
    press(98);
    x.openbw_render(0);
    assert.equal(commandRows().filter(command => command[1] === 'Cancel').length, 1);
    const depot = commandRows().find(command => command[1] === 'Supply Depot');
    assert.ok(depot);
    press(depot[0].charCodeAt(0));
    x.openbw_render(0);
    assert.equal(x.openbw_cursor(), 2);
    assert.equal(read(x.openbw_card()).split('\n')[0].split('\t')[1], '', 'Placement must not label worker HP as building HP');
    assert.deepEqual(commandRows().map(command => command[1]), ['Confirm', 'Cancel']);
    assert.equal(commandRows()[0][2], '0');
  };
  chooseDepot();
  assert.equal(x.openbw_placement_flags(), 1, 'A normal building starts without a saved placement');
  assert.equal(x.openbw_placement_contains(100, 100), 0, 'A first tap cannot confirm an absent outline');
  press(99);
  x.openbw_render(0);
  assert.equal(records().length, 0, 'Confirm must not build before choosing a location');
  x.openbw_preview_placement(0, 0);
  x.openbw_mouse_move(-1, -1);
  x.openbw_render(0);
  assert.equal(x.openbw_edge(), 0, 'Placement preview must not edge-scroll');
  assert.equal(records().length, 0, 'Preview must not build');
  press(0, 41);
  x.openbw_render(0);
  assert.notEqual(x.openbw_cursor(), 2);
  assert.equal(records().length, 0, 'Cancel must not build');
  chooseDepot();
  let validPreview = false;
  let previewScreenX = 0, previewScreenY = 0;
  for (let screenY = 48; screenY < 720 && !validPreview; screenY += 32) {
    for (let screenX = 48; screenX < 1200; screenX += 32) {
      x.openbw_preview_placement(screenX, screenY);
      if (commandRows()[0][2] === '1') {
        validPreview = true;
        previewScreenX = screenX;
        previewScreenY = screenY;
        break;
      }
    }
  }
  assert.ok(validPreview, 'Test map must contain a valid Supply Depot location');
  assert.equal(x.openbw_placement_flags(), 5, 'A normal building exposes its saved map-space outline');
  assert.equal(x.openbw_placement_contains(previewScreenX, previewScreenY), 1, 'A tap inside the saved native outline is recognized');
  assert.equal(x.openbw_placement_contains(-1, -1), 0, 'Out-of-viewport taps never confirm placement');
  x.openbw_mouse_move(-1, -1);
  x.openbw_render(0);
  assert.equal(commandRows()[0][2], '1', 'A parked cursor must not lose the saved preview');
  assert.equal(records().length, 0);
  x.openbw_pan(32, 32);
  x.openbw_render(0);
  assert.equal(x.openbw_placement_contains(previewScreenX - 32, previewScreenY - 32), 1, 'The map-fixed outline moves on screen when the camera pans');
  press(99);
  x.openbw_render(0);
  const placed = records().find(record => record[0] === 12);
  assert.ok(placed, 'Confirm must issue the build command');
  assert.deepEqual(placed.slice(6, 8), [109, 0]);
  const expectedTileX = Math.floor((previewScreenX + Number(building[3]) - buildingScreenX - 48 + 16) / 32);
  const expectedTileY = Math.floor((previewScreenY + Number(building[4]) - buildingScreenY - 32 + 16) / 32);
  assert.equal(placed[2] | placed[3] << 8, expectedTileX, 'Camera movement must not change the preview map tile');
  assert.equal(placed[4] | placed[5] << 8, expectedTileY);
  assert.notEqual(x.openbw_cursor(), 2);
  assert.equal(x.openbw_placement_flags(), 0, 'Confirming clears the saved outline');
  x.openbw_out_clear();
  x.openbw_pan(-32, -32);
  x.openbw_render(0);

  x.openbw_set_touch_controls(0);
  press(98);
  x.openbw_render(0);
  const desktopDepot = commandRows().find(command => command[1] === 'Supply Depot');
  assert.ok(desktopDepot);
  press(desktopDepot[0].charCodeAt(0));
  x.openbw_mouse_move(previewScreenX, previewScreenY);
  x.openbw_render(0);
  assert.equal(x.openbw_cursor(), 2, 'Mouse hover keeps the desktop placement command active');
  assert.ok(!commandRows().some(command => command[1] === 'Confirm'), 'Desktop placement must not require mobile confirmation');
  assert.equal(records().length, 0, 'Mouse hover previews without placing');
  x.openbw_mouse_button(1, 1, previewScreenX, previewScreenY, 1);
  x.openbw_mouse_button(0, 1, previewScreenX, previewScreenY, 1);
  x.openbw_render(0);
  assert.ok(records().some(record => record[0] === 12), 'One desktop click must issue the building command');
  assert.notEqual(x.openbw_cursor(), 2, 'One desktop click finishes placement without Confirm');
  x.openbw_out_clear();
  x.openbw_set_touch_controls(1);

  x.openbw_debug_select(Number(building[0]), 0);
  const clickSelected = (screenX, screenY, clicks = 1) => {
    x.openbw_mouse_button(1, 1, screenX, screenY, clicks);
    x.openbw_mouse_button(0, 1, screenX, screenY, clicks);
    x.openbw_render(0);
  };
  clickSelected(buildingScreenX, buildingScreenY);
  assert.equal(read(x.openbw_card()), '', 'Clicking a selected building must deselect it');
  clickSelected(buildingScreenX, buildingScreenY);
  assert.match(read(x.openbw_card()), /^Command Center/);
  clickSelected(buildingScreenX, buildingScreenY);
  assert.equal(read(x.openbw_card()), '');
  x.openbw_set_touch_controls(0);
  x.openbw_debug_select(Number(building[0]), 0);
  clickSelected(buildingScreenX, buildingScreenY);
  assert.equal(read(x.openbw_card()), '', 'Desktop single click must also deselect');
  const currentWorker = units().find(unit => Number(unit[0]) === Number(worker[0]));
  const workerScreenX = Number(currentWorker[3]) - Number(building[3]) + buildingScreenX;
  const workerScreenY = Number(currentWorker[4]) - Number(building[4]) + buildingScreenY;
  x.openbw_debug_select(Number(worker[0]), 0);
  clickSelected(workerScreenX, workerScreenY);
  assert.equal(read(x.openbw_card()), '', 'Clicking a selected mobile unit must deselect it');
  x.openbw_set_touch_controls(1);
  x.openbw_debug_select(Number(worker[0]), 0);
  clickSelected(workerScreenX, workerScreenY, 2);
  const visibleWorkers = units().filter(unit => unit[1] === 'SCV' && unit[2] === worker[2])
    .filter(unit => Number(unit[3]) >= Number(building[3]) - buildingScreenX
      && Number(unit[3]) < Number(building[3]) - buildingScreenX + 1280
      && Number(unit[4]) >= Number(building[4]) - buildingScreenY
      && Number(unit[4]) < Number(building[4]) - buildingScreenY + 800);
  const doubleTapSelection = read(x.openbw_wires()).trim().split('\n').filter(Boolean);
  assert.equal(doubleTapSelection.length, visibleWorkers.length, 'Double-tap must select matching units only within the view');
  assert.ok(doubleTapSelection.some(line => Number(line.split('\t')[0]) === Number(worker[0])));
  x.openbw_debug_select(Number(worker[0]), 0);
  clickSelected(workerScreenX, workerScreenY);
  assert.equal(read(x.openbw_card()), '', 'An ordinary later tap must still deselect');
  x.openbw_debug_select(Number(ghost[0]), 0);
  x.openbw_key(1, 0, 224);
  press(55, 36);
  x.openbw_key(0, 0, 224);
  x.openbw_render(0);
  press(55, 36);
  x.openbw_render(0);
  press(55, 36);
  x.openbw_render(0);
  const ghostPosition = units().find(unit => Number(unit[0]) === Number(ghost[0]));
  const ghostMapLeft = Math.max(0, Math.min(Number(ghostPosition[3]) - 640, x.openbw_map_w() * 32 - 1280));
  const ghostMapTop = Math.max(0, Math.min(Number(ghostPosition[4]) - 400, x.openbw_map_h() * 32 - 800));
  const strikeGroundX = Number(ghostPosition[3]) + (Number(ghostPosition[3]) < 1024 ? 320 : -320);
  const strikeGroundY = Number(ghostPosition[4]) + (Number(ghostPosition[4]) < 1024 ? 160 : -160);
  for (const mobile of [false, true]) {
    x.openbw_set_touch_controls(mobile ? 1 : 0);
    for (const [mapX, mapY] of [[Number(building[3]), Number(building[4])], [strikeGroundX, strikeGroundY]]) {
      x.openbw_debug_select(Number(ghost[0]), 0);
      x.openbw_out_clear();
      press(110, 17);
      x.openbw_render(0);
      assert.ok([1, 4].includes(x.openbw_cursor()));
      x.openbw_mouse_move(mapX - ghostMapLeft, mapY - ghostMapTop);
      x.openbw_mouse_button(1, 1, mapX - ghostMapLeft, mapY - ghostMapTop, 1);
      x.openbw_mouse_button(0, 1, mapX - ghostMapLeft, mapY - ghostMapTop, 1);
      x.openbw_render(0);
      const nuclearOrder = records().find(record => record[0] === 21);
      assert.ok(nuclearOrder, 'A Nuclear Strike target click must issue an order');
      assert.equal(nuclearOrder[9], 126, 'Ghost must receive NukePaint, not the internal CastNuclearStrike order');
      assert.equal(nuclearOrder[5] | nuclearOrder[6] << 8, 0, 'Nuclear Strike targets the clicked position, including over buildings');
      assert.equal(nuclearOrder[1] | nuclearOrder[2] << 8, mapX);
      assert.equal(nuclearOrder[3] | nuclearOrder[4] << 8, mapY);
      assert.equal(Number(read(x.openbw_wires()).split('\t')[0]), Number(ghost[0]), 'Targeting a building must not select it');
      apply();
      assert.match(read(x.openbw_debug_dump()), /order=126 /, 'Engine must accept the Ghost nuclear-paint order');
    }
  }
  let nuclearLaunchSeen = false;
  let ghostMovedForStrike = false;
  for (let frame = 0; frame < 900 && !nuclearLaunchSeen; frame++) {
    x.openbw_step();
    const currentUnits = units();
    const currentGhost = currentUnits.find(unit => Number(unit[0]) === Number(ghost[0]));
    if (Number(currentGhost[3]) !== Number(ghostPosition[3]) || Number(currentGhost[4]) !== Number(ghostPosition[4]))
      ghostMovedForStrike = true;
    nuclearLaunchSeen = currentUnits.some(unit => unit[1] === 'Nuclear Missile' && unit[5] === '125');
  }
  assert.ok(ghostMovedForStrike, 'Ghost must approach an out-of-range strike location');
  assert.ok(nuclearLaunchSeen, 'A ready missile must launch after the Ghost paints the target');
  x.openbw_debug_select(Number(worker[0]), 0);
  x.openbw_set_command_presentation(2, 2, 2);
  const presentationRows = () => read(x.openbw_card()).split('\n').slice(1).map(row => row.split('\t'));
  const fullCommands = presentationRows().map(row => [row[1], row[10]]);
  for (const label of ['Gather', 'Repair', 'Hold', 'Patrol', 'Advanced'])
    assert.ok(fullCommands.some(row => row[0] === label), `Full actions must expose ${label}`);
  assert.ok(fullCommands.every(row => /^[a-z-]+:\d+:\d+:\d+:\d+$/.test(row[1])), 'Commands have stable, parameterized identities');
  for (const touch of [0, 1, 0, 1]) {
    x.openbw_set_touch_controls(touch);
    assert.deepEqual(presentationRows().map(row => [row[1], row[10]]), fullCommands,
      'Explicit presentation must not change when the input device changes');
  }
  x.openbw_set_command_presentation(1, 2, 1);
  for (const label of ['Gather', 'Repair', 'Hold', 'Patrol'])
    assert.equal(presentationRows().some(row => row[1] === label), false, `Contextual actions must hide ${label}`);
  assert.ok(presentationRows().some(row => row[1] === 'Advanced'), 'Split build menus remain available with contextual actions');
  press(114);
  x.openbw_render(0);
  assert.equal(x.openbw_cursor(), 1, 'Hidden Repair remains available through its keyboard command');
  press(0, 41);
  x.openbw_render(0);
  x.openbw_set_command_presentation(2, 1, 2);
  assert.equal(presentationRows().some(row => row[1] === 'Advanced'), false, 'Combined building presentation hides only the redundant submenu');
  press(98);
  x.openbw_render(0);
  assert.ok(presentationRows().some(row => row[1] === 'Science Facility'), 'Combined menu includes advanced buildings');
  press(0, 41);
  x.openbw_render(0);
  x.openbw_set_command_presentation(2, 2, 2);
  press(98);
  x.openbw_render(0);
  assert.equal(presentationRows().some(row => row[1] === 'Science Facility'), false, 'Split Basic menu excludes advanced buildings');
  press(0, 41);
  x.openbw_render(0);
  press(118);
  x.openbw_render(0);
  assert.ok(presentationRows().some(row => row[1] === 'Science Facility'), 'Split Advanced menu includes advanced buildings');
  press(0, 41);
  x.openbw_render(0);
  x.openbw_set_touch_controls(1);
  for (const size of [48, 96, 192, 384]) {
    x.openbw_set_minimap_size(size);
    assert.equal(x.openbw_minimap_bounds(2), size, 'Square map uses the configured minimap width');
    assert.equal(x.openbw_minimap_bounds(3), size, 'Square map uses the configured minimap height');
    for (const fraction of [.25, .5, .75]) {
      x.openbw_debug_select(Number(worker[0]), 0);
      x.openbw_out_clear();
      const point = [x.openbw_minimap_bounds(0) + Math.floor(size * fraction),
        x.openbw_minimap_bounds(1) + Math.floor(size * fraction)];
      x.openbw_mouse_button(1, 3, ...point, 1);
      x.openbw_mouse_button(0, 3, ...point, 1);
      x.openbw_render(0);
      const order = records().find(record => record[0] === 20 || record[0] === 21);
      assert.ok(order, 'Scaled minimap accepts contextual orders');
      const expected = Math.floor(Math.floor(size * fraction) * x.openbw_map_w() / size) * 32 + 16;
      assert.equal(order[1] | order[2] << 8, expected, 'Minimap order X follows the rendered scale');
      assert.equal(order[3] | order[4] << 8, expected, 'Minimap order Y follows the rendered scale');
    }
  }
  x.openbw_set_minimap_size(0);
  const barracksUnit = units().find(unit => unit[1] === 'Barracks');
  x.openbw_debug_select(Number(barracksUnit[0]), 0);
  x.openbw_debug_resources(10000, 10000);
  x.openbw_out_clear();
  const marineCommand = commandShortcuts(read(x.openbw_shortcut_card())).find(row => row.label === 'Marine');
  assert.equal(marineCommand.id, 'train:0:44:61:0');
  assert.equal(activateCommand(x, marineCommand.command), 1);
  assert.ok(records().some(record => record[0] === 31 && record[1] === 0), 'Command identity dispatch produces the normal training packet');
  apply();
  assert.equal(Number(read(x.openbw_resources()).split('\t')[0]), 9950, 'Remapped production uses normal paid training');
  x.openbw_debug_select(Number(worker[0]), 0);
  x.openbw_set_command_presentation(1, 1, 1);
  const hiddenRepair = commandShortcuts(read(x.openbw_shortcut_card())).find(row => row.label === 'Repair');
  assert.ok(hiddenRepair, 'Shortcut card retains commands hidden from the HUD');
  assert.doesNotMatch(read(x.openbw_card()), /\tRepair\t/, 'Reading keyboard commands must restore the filtered HUD');
  assert.equal(activateCommand(x, hiddenRepair.command), 1);
  assert.equal(x.openbw_cursor(), 1);
  press(0, 41); x.openbw_render(0);
  x.openbw_out_clear();
  x.openbw_key(1, 0, 225);
  const attackCommand = commandShortcuts(read(x.openbw_shortcut_card())).find(row => row.label === 'Attack');
  activateCommand(x, attackCommand.command);
  x.openbw_mouse_button(1, 1, 1000, 200, 1);
  x.openbw_mouse_button(0, 1, 1000, 200, 1);
  x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 21)[10], 1, 'Identity dispatch retains Shift-queued targeting');
  x.openbw_key(0, 0, 225); x.openbw_render(0); x.openbw_out_clear();
  x.openbw_set_paused(1);
  assert.equal(activateCommand(x, attackCommand.command), 0);
  assert.equal(x.openbw_out_len(), 0, 'Paused identity dispatch cannot issue orders');
  x.openbw_set_paused(0);
  assert.equal(activateCommand(x, 'train:227:44:61:0'), -1, 'Unavailable identities are rejected without substituting a command');
  x.openbw_set_command_presentation(2, 2, 2);
  send(barracksUnit, [31, 34, 0]);
  advance(1600);
  const medic = units().find(unit => unit[1] === 'Medic' && unit[2] === worker[2]);
  assert.ok(medic, 'Normal paid training must complete a Medic');
  x.openbw_debug_select(Number(medic[0]), 0);
  const medicRows = commandShortcuts(read(x.openbw_shortcut_card()));
  assert.equal(medicRows.some(row => row.command.startsWith('attack:')), false, 'Medics must not expose an Attack command');
  const heal = medicRows.find(row => row.command.startsWith('heal:'));
  assert.ok(heal, 'Medics expose their native healing order');
  const patient = units().find(unit => unit[1] === 'Marine' && unit[2] === worker[2]);
  x.openbw_debug_set_life(Number(patient[0]), 10, -1);
  x.openbw_pan(Number(patient[3]) - 640 - x.openbw_camera(0), Number(patient[4]) - 400 - x.openbw_camera(1));
  x.openbw_render(0);
  const point = [Number(patient[3]) - x.openbw_camera(0), Number(patient[4]) - x.openbw_camera(1)];
  x.openbw_out_clear();
  activateCommand(x, heal.command);
  x.openbw_mouse_button(1, 1, 1100, 100, 1); x.openbw_mouse_button(0, 1, 1100, 100, 1); x.openbw_render(0);
  assert.equal(x.openbw_out_len(), 0, 'Invalid Heal targets do not issue commands');
  assert.match(read(x.openbw_error()), /Cannot heal this target/);
  activateCommand(x, heal.command);
  x.openbw_mouse_button(1, 1, ...point, 1); x.openbw_mouse_button(0, 1, ...point, 1); x.openbw_render(0);
  const healingOrder = records().find(record => record[0] === 21);
  assert.ok(healingOrder, 'Heal emits the normal targeted order packet');
  assert.equal(healingOrder[5] | healingOrder[6] << 8, Number(patient[0]));
  apply();
  advance(180);
  x.openbw_debug_select(Number(patient[0]), 0);
  assert.equal(Number(read(x.openbw_wires()).split('\t')[2]), 40, 'The native Medic order must heal the Marine to full health');
  x.openbw_debug_select(Number(medic[0]), 0);
  x.openbw_debug_select(Number(patient[0]), 1);
  const mixedRows = commandShortcuts(read(x.openbw_shortcut_card()));
  const mixedAttack = mixedRows.find(row => row.command.startsWith('attack:'));
  const mixedHeal = mixedRows.find(row => row.command.startsWith('heal:'));
  assert.ok(mixedAttack && mixedHeal, 'A mixed Marine/Medic selection exposes both Attack and Heal');
  assert.notEqual(mixedAttack.key, mixedHeal.key, 'Classic mixed-group shortcuts must not collide');
  x.openbw_out_clear();
  activateCommand(x, mixedAttack.command);
  x.openbw_mouse_button(1, 1, 1100, 100, 1); x.openbw_mouse_button(0, 1, 1100, 100, 1); x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 9)?.[1], 2, 'Mixed Attack retains the whole selected group');
  assert.equal(records().find(record => record[0] === 21)?.[9], 14, 'Mixed Attack emits ordinary AttackMove');
  x.openbw_out_clear();
  send(barracksUnit, [31, 34, 0]);
  advance(800);
  const medics = units().filter(unit => unit[1] === 'Medic' && unit[2] === worker[2]);
  assert.equal(medics.length, 2, 'The fixture trains two Medics through normal production');
  x.openbw_debug_select(Number(medics[0][0]), 0);
  x.openbw_debug_select(Number(medics[1][0]), 1);
  x.openbw_debug_set_life(Number(patient[0]), 10, -1);
  const groupHeal = commandShortcuts(read(x.openbw_shortcut_card())).find(row => row.command.startsWith('heal:'));
  x.openbw_out_clear();
  activateCommand(x, groupHeal.command);
  x.openbw_mouse_button(1, 1, ...point, 1); x.openbw_mouse_button(0, 1, ...point, 1); x.openbw_render(0);
  assert.equal(records().find(record => record[0] === 9)?.[1], 2, 'Heal orders retain the selected Medic subgroup');
  apply();
  advance(180);
  x.openbw_debug_select(Number(patient[0]), 0);
  assert.equal(Number(read(x.openbw_wires()).split('\t')[2]), 40, 'Grouped Medic healing uses the native heal implementation');
  x.openbw_debug_select(Number(barracksUnit[0]), 0);
  send(barracksUnit, [31, 0, 0]);
  x.openbw_render(0);
  const busyLift = commandShortcuts(read(x.openbw_shortcut_card())).find(row => row.command.startsWith('lift:'));
  assert.equal(busyLift.fields[2], '0', JSON.stringify({ resources: read(x.openbw_resources()), status: read(x.openbw_status()), unit: read(x.openbw_debug_dump()) }));
  assert.equal(busyLift.fields[11], 'Building is busy');
  x.openbw_out_clear();
  activateCommand(x, busyLift.command);
  assert.match(read(x.openbw_error()), /Building is busy/);
  assert.equal(x.openbw_out_len(), 0, 'Blocked actions report a reason without issuing a command');
  x.openbw_debug_select(Number(worker[0]), 0);
  press(98); x.openbw_render(0);
  const locked = commandShortcuts(read(x.openbw_shortcut_card())).find(row => row.fields[2] === '0' && row.fields[7]);
  assert.ok(locked, 'The worker has a source-gated building prerequisite to check');
  x.openbw_out_clear();
  activateCommand(x, locked.command);
  assert.ok(read(x.openbw_error()).endsWith(`Requires ${locked.fields[7]}`));
  assert.equal(x.openbw_out_len(), 0);
  console.log('Native Medic healing, support-unit orders and disabled-action explanations passed.');
  x.openbw_set_touch_controls(1);
  const markerUnit = units().find(unit => {
    if (unit[2] !== '0' || !['Marine', 'Vulture', 'Ghost'].includes(unit[1]) || unit[5] === '0') return false;
    x.openbw_debug_select(Number(unit[0]), 0);
    return x.openbw_touch_attack_move_available() === 1;
  });
  assert.ok(markerUnit, 'A commandable combat unit is available for the raster check');
  const markerPoint = [[1000, 200], [1000, 400], [800, 200], [400, 200]].find(point => {
    x.openbw_mouse_move(...point); x.openbw_render(0);
    return x.openbw_cursor() === 0;
  });
  assert.ok(markerPoint, 'Empty map ground for the order marker');
  const markerPixel = ([screenX, screenY], dx = 0, dy = 0) => {
    const pointer = x.openbw_framebuffer() + 4 * ((screenY + dy) * x.openbw_framebuffer_width() + screenX + dx);
    return Array.from(new Uint8Array(memory.buffer, pointer, 3));
  };
  const crosshairPixels = point => [[-7, 0], [7, 0], [0, -7], [0, 7]].map(offset => markerPixel(point, ...offset));
  assert.equal(x.openbw_touch_attack_move(...markerPoint, 0), 1);
  x.openbw_mouse_move(-1, -1); x.openbw_render(0);
  const attackColor = crosshairPixels(markerPoint)[0];
  assert.ok(attackColor[0] > attackColor[1] && attackColor[0] > attackColor[2], 'Attack-Move uses the attack palette');
  assert.deepEqual(crosshairPixels(markerPoint), Array(4).fill(attackColor), 'Immediate Attack-Move draws a four-armed marker');
  x.openbw_mouse_button(1, 3, ...markerPoint, 1); x.openbw_mouse_button(0, 3, ...markerPoint, 1);
  x.openbw_mouse_move(-1, -1); x.openbw_render(0);
  assert.notDeepEqual(crosshairPixels(markerPoint), Array(4).fill(attackColor), 'An ordinary Move restores the original marker');

  const attackWaypoint = [1040, 416], moveWaypoint = [928, 392];
  const toScreen = point => {
    const camera = read(x.openbw_debug_dump()).match(/camera=(-?\d+),(-?\d+)/);
    return point.map((value, axis) => value - Number(camera[axis + 1]));
  };
  for (const [pos, order, queued] of [[[1120, 388], 6, 0], [attackWaypoint, 14, 1], [moveWaypoint, 6, 1]]) {
    send(markerUnit, [21, ...word(pos[0]), ...word(pos[1]), 0, 0, 228, 0, order, queued]);
  }
  x.openbw_set_order_lines(1); x.openbw_render(500);
  assert.deepEqual(crosshairPixels(toScreen(attackWaypoint)), Array(4).fill(attackColor), 'A queued Attack-Move retains its crosshair before a later Move');
  const moveColor = markerPixel(toScreen(moveWaypoint));
  assert.ok(moveColor[1] > moveColor[0] && moveColor[1] > moveColor[2], 'The subsequent Move retains its green diamond');
  console.log('Immediate and queued Attack-Move markers are distinct from Move.');
  console.log('Command identity dispatch, paid Marine training, hidden commands, Shift queueing and pause guards passed.');
  console.log('Independent minimap sizing and native contextual-order coordinates passed at four scales.');
  console.log('Independent command visibility, building menus, stable identities and hidden keyboard actions passed.');
  console.log('Command checks passed: actual nuclear targeting/launch, placement, selection, smart orders, queues, tank modes and Vulture mines.');
}
