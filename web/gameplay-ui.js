const { default: commandCatalog } = await import('./hotkey-catalog.js' + new URL(import.meta.url).search);
const kind = row => row?.command.split(':')[0];
const abilityFamily = row => {
  const action = kind(row);
  if (['siege', 'unsiege'].includes(action)) return 'siege';
  if (['cloak', 'decloak'].includes(action)) return 'cloak';
  if (['burrow', 'unburrow'].includes(action)) return 'burrow';
  return row?.command;
};
const abilityPriority = ['siege', 'unsiege', 'stim', 'cloak', 'decloak', 'spell',
  'fighter', 'unload-all', 'burrow', 'unburrow', 'archon', 'dark-archon', 'morph'];
const profiles = new Map();
const knownTypes = new Set(commandCatalog.flatMap(entry => entry.scopes.filter(scope => scope.startsWith('unit:')).map(scope => scope.slice(5))));
for (const entry of commandCatalog) {
  if (!abilityPriority.includes(entry.id.split(':')[0])) continue;
  for (const scope of entry.scopes.filter(scope => scope.startsWith('unit:'))) {
    const type = scope.slice(5);
    if (!profiles.has(type)) profiles.set(type, []);
    profiles.get(type).push({ command: entry.id });
  }
}
for (const [type, abilities] of profiles) {
  abilities.sort((a, b) => abilityPriority.indexOf(kind(a)) - abilityPriority.indexOf(kind(b)));
  profiles.set(type, [...new Set(abilities.map(abilityFamily))].slice(0, 2));
}

const statNames = {
  armor: 'Armor', plasma: 'Shield armor', attack: 'Attack', ground: 'Ground', air: 'Air',
  interceptors: 'Interceptors', scarabs: 'Scarabs', kills: 'Kills',
};

export function unitStatsMarkup(records, iconURL) {
  if (!records.length) return '';
  const stats = records.map(record => {
    const [kind, ...numbers] = record.split(',');
    const [icon, level, value, hits] = numbers.map(Number);
    const amount = hits > 1 ? `${value}×${hits}` : String(value);
    const name = statNames[kind];
    const description = `${name}: ${amount}` + (level >= 0 ? ` (level ${level})` : '');
    const src = icon >= 0 ? iconURL(icon) : '';
    const picture = src ? `<img alt="" src="${src}">` : '';
    const badge = level >= 0 ? `<sup>${level}</sup>` : '';
    return `<span class="unit-stat" data-kind="${kind}" title="${description}" aria-label="${description}">` +
      `<span class="unit-symbol">${picture}${badge}</span><span class="unit-label">${name}</span>` +
      `<strong>${amount}</strong></span>`;
  });
  return `<span class="unit-stats">${stats.join('')}</span>`;
}

export function compactCommandsEnabled(options, mobile, cursor, context) {
  return mobile && options.commands === 'contextual' && options.layout === 'adaptive' &&
    (cursor === 0 || cursor === 3) && context.split('\t')[1] === '0';
}

// The catalog uses numeric unit types, shared with the engine's shortcut card.
const mobileTypes = [
  'Marine','Ghost','Vulture','Goliath',null,'Siege Tank',null,'SCV','Wraith','Science Vessel','Gui Montag',
  'Dropship','Battlecruiser','Spider Mine','Nuclear Missile','Civilian','Kerrigan','Alan Schezar',null,
  'Raynor (Vulture)','Raynor (Marine)','Tom Kazansky','Magellan','Duke (Tank)',null,'Duke (Siege)',null,
  'Mengsk','Hyperion','Norad II','Siege Tank (sieged)',null,'Firebat',null,'Medic',null,null,
  'Zergling','Hydralisk','Ultralisk','Broodling','Drone','Overlord','Mutalisk','Guardian','Queen','Defiler',
  'Scourge','Torrasque','Matriarch','Infested Terran','Infested Kerrigan','Unclean One','Hunter Killer',
  'Devouring One','Kukulza (Mutalisk)','Kukulza (Guardian)','Yggdrasill','Valkyrie',null,'Corsair',
  'Dark Templar','Devourer','Dark Archon','Probe','Zealot','Dragoon','High Templar','Archon','Shuttle',
  'Scout','Arbiter','Carrier','Interceptor','Dark Templar (hero)','Zeratul','Tassadar/Zeratul',
  'Fenix (Zealot)','Fenix (Dragoon)','Tassadar','Mojo','Warbringer','Gantrithor','Reaver','Observer','Scarab',
  'Danimoth','Aldaris','Artanis',null,null,'Cargo Ship','Mercenary Gunship',null,null,null,null,null,
  'Raszagal','Samir Duran','Alexei Stukov',null,'DuGalle','Lurker','Infested Duran',
];
const decks = new Map();
for (const [type, name] of mobileTypes.entries()) {
  if (!name) continue;
  const entries = commandCatalog.filter(entry => entry.scopes.includes(`unit:${type}`) &&
    !/^(confirm|advanced-menu|back):/.test(entry.id));
  if (!entries.some(entry => entry.id.startsWith('move:'))) continue;
  const commands = new Map(entries.map(({ id, label }) => [abilityFamily({command: id}),
    id.startsWith('build-menu:') ? 'Build' : label]));
  decks.set(String(type), { name, commands });
}

export function validateDecks(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid command layouts.');
  const result = {};
  for (const [type, slots] of Object.entries(value)) {
    const deck = decks.get(type);
    if (!deck || !Array.isArray(slots) || ![3, 5].includes(slots.length) ||
        slots.some(id => id !== null && !deck.commands.has(id)) ||
        new Set(slots.filter(Boolean)).size !== slots.filter(Boolean).length)
      throw new Error(`Invalid command layout for unit ${type}.`);
    result[type] = [...slots];
  }
  return result;
}

export function createCompactCommands() {
  const contexts = new Map();
  return (rows, context, keepMove = false, workerAction = 'attack', layouts = {}) => {
    if (!rows.some(row => kind(row) === 'move')) return null;
    const worker = rows.some(row => kind(row) === 'build-menu');
    const take = action => rows.find(row => kind(row) === action) || null;
    const attack = take('attack'), heal = take('heal');
    const pinMove = keepMove && attack !== null && !worker;
    let primary = worker ? [take(workerAction) || attack, take('build-menu'), take('stop')]
      : [attack || heal || take('move'), attack && heal ? heal : take('hold'), take('stop')];
    if (!worker) {
      const abilities = rows.filter(row => abilityPriority.includes(kind(row)))
        .sort((a, b) => abilityPriority.indexOf(kind(a)) - abilityPriority.indexOf(kind(b)));
      const type = context.split('\t')[0];
      const slots = [...(profiles.get(type) || contexts.get(context) || [])];
      for (const ability of abilities) {
        const family = abilityFamily(ability);
        if (slots.length < 2 && !slots.includes(family)) slots.push(family);
      }
      contexts.set(context, slots);
      if (slots.length || !knownTypes.has(type)) {
        if (pinMove) primary.splice(1, 0, take('move'));
        for (let index = 0; index < (pinMove ? 1 : 2); index++)
          primary.push(abilities.find(row => abilityFamily(row) === slots[index]) || null);
      } else if (pinMove) primary[1] = take('move');
    }
    const custom = layouts[context.split('\t')[0]];
    if (custom) primary = custom.map(slot => rows.find(row => abilityFamily(row) === slot) || null);
    const ids = new Set(primary.filter(Boolean).map(row => row.command));
    const secondary = rows.filter(row => !ids.has(row.command));
    return { worker, primary: [...primary, null], secondary };
  };
}

export function createDeckEditor({ get, change }) {
  const type = document.getElementById('deck-type');
  const grid = document.getElementById('deck-slots');
  const size = document.getElementById('deck-size');
  for (const [key, deck] of [...decks].sort((a,b) => a[1].name.localeCompare(b[1].name)))
    type.add(new Option(deck.name, key));
  type.value = '7';
  function slotsForUnit() {
    if (get().layouts[type.value]) return get().layouts[type.value];
    const rows = commandCatalog.filter(entry => entry.scopes.includes(`unit:${type.value}`)).map(entry => ({ command: entry.id }));
    return createCompactCommands()(rows, type.value, get().groundTap === 'attack-move', get().workerAction)
      .primary.slice(0,-1).map(row => row ? abilityFamily(row) : null);
  }
  function render() {
    const slots = slotsForUnit(), commands = decks.get(type.value).commands;
    size.value = String(slots.length);
    grid.replaceChildren();
    grid.style.setProperty('--cols', slots.length === 3 ? 2 : 3);
    slots.forEach((id, index) => {
      const select = document.createElement('select');
      select.ariaLabel = `Command ${index + 1}`;
      select.add(new Option('Empty', ''));
      for (const [key, label] of commands) select.add(new Option(label, key));
      select.value = id || '';
      select.onchange = () => {
        const other = slots.indexOf(select.value);
        if (other >= 0) slots[other] = id;
        slots[index] = select.value || null;
        save(slots);
        grid.children[index].focus({preventScroll:true});
      };
      grid.append(select);
    });
    const more = document.createElement('span');
    more.textContent = 'More';
    grid.append(more);
    document.getElementById('deck-more').textContent = 'More: ' +
      ([...commands].filter(([id]) => !slots.includes(id)).map(([,name]) => name).join(', ') || 'No additional commands');
  }
  function save(slots) {
    const layouts = { ...get().layouts };
    if (slots) layouts[type.value] = slots;
    else delete layouts[type.value];
    change(layouts);
    render();
  }
  size.onchange = () => save([...slotsForUnit(), null, null].slice(0, Number(size.value)));
  type.onchange = render;
  document.getElementById('deck-reset').onclick = () => save(null);
  return render;
}

export function createObjectiveUpdates() {
  let text = null, unread = false;
  return {
    get unread() { return unread; },
    update(next, { viewed = false, recovering = false } = {}) {
      const changed = text !== null && !!text.trim() && next !== text;
      text = next;
      if (viewed || recovering) unread = false;
      else if (changed) unread = true;
      return { changed, unread, announce: changed && !recovering && !viewed };
    },
    acknowledge() { unread = false; },
  };
}
