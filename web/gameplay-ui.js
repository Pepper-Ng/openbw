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

export function compactCommandsEnabled(options, mobile, cursor, context) {
  return mobile && options.commands === 'contextual' && options.layout === 'adaptive' &&
    (cursor === 0 || cursor === 3) && context.split('\t')[1] === '0';
}

export function createCompactCommands() {
  const contexts = new Map();
  return (rows, context, keepMove = false, workerAction = 'attack') => {
    if (!rows.some(row => kind(row) === 'move')) return null;
    const worker = rows.some(row => kind(row) === 'build-menu');
    const take = action => rows.find(row => kind(row) === action) || null;
    const attack = take('attack'), heal = take('heal');
    const pinMove = keepMove && attack !== null && !worker;
    const primary = worker ? [take(workerAction) || attack, take('build-menu'), take('stop')]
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
    const ids = new Set(primary.filter(Boolean).map(row => row.command));
    const secondary = rows.filter(row => !ids.has(row.command));
    return { worker, primary: [...primary, null], secondary };
  };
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
