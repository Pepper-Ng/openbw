const $ = id => document.getElementById(id);
const key = id => `openbw-mission-record:${id}`;
const clock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

// Each objective string has its own bullet order. Match only reviewed goals to
// TRIG victory records and condition slots. Survival rules stay plain text.
const victory = (record, ...bullets) => ({ record, bullets });
const firstOrders = victory(1, 2, 1, 0);
const objectivePages = {
  tutorial:   { 13: victory(6, 0, 1, 2) },
  terran01:   { 19: firstOrders, 21: firstOrders, 9: victory(1, 1, 0, null) },
  terran02:   { 3: victory(14, 0, null) },
  terran04:   { 29: victory(4, 0, null) },
  terran05:   { 16: victory(12, 0, null) },
  terran06:   { 24: victory(1, null, [0, 1]) },
  terran07:   { 16: victory(2, 0, null) },
  terran08:   { 19: victory(1, 0, null) },
  terran09:   { 34: victory(0, 0, null, null), 68: victory(0, 0, null, null) },
  terran10:   { 29: victory(1, 0, null) },
  zerg01:     { 13: victory(2, 1, 2, null), 9: victory(2, 1, 2, null, 0) },
  zerg02:     { 22: victory(1, 0) },
  zerg04:     { 21: victory(4, 0, null) },
  zerg05:     { 30: victory(5, 0, null) },
  zerg07:     { 22: victory(2, 0) },
  zerg08:     { 24: victory(2, [0, 1], null, null) },
  zerg09:     { 18: victory(1, 0) },
  zerg10:     { 2: victory(3, 0) },
  protoss01:  { 32: victory(5, null, 0, null) },
  protoss02:  { 29: victory(3, null, 0, null), 27: victory(3, 0, null) },
  protoss03:  { 13: victory(2, 0) },
  protoss04:  { 17: victory(4, [0, 1]) },
  protoss05:  { 2: victory(4, [0, 1]) },
  protoss06:  { 55: victory(14, 0, null) },
  protoss08:  { 11: victory(4, 0, null) },
  protoss09:  { 11: victory(8, [0, 1], null) },
  protoss10:  { 34: victory(5, 0, null) },
  bwprotoss02: { 68: victory(2, 0) },
  bwprotoss05: { 114: victory(3, [0, 1, 2, 3, 4], null) },
  bwterran01: { 8: victory(11, 0), 44: victory(11, 0, null) },
  bwzerg02:   { 244: victory(47, 0) },
  bwzerg03:   { 130: victory(11, 0, null, null) },
  // Record 14 spawns both heroes, then sets switch 3. Absence before that isn't a kill.
  bwzerg05:   { 29: { ...victory(5, 0, 1, 2), afterSpawn: 3 } },
  bwzerg06:   { 130: victory(1, 0) },
  bwzerg10:   { 10: victory(3, [0, 1, 2]) },
};

export function objectiveProgress(engine, mission, page, bulletCount) {
  const plan = objectivePages[mission]?.[page];
  if (!plan || plan.bullets.length !== bulletCount || !engine.openbw_mission_goal) return [];
  const waiting = plan.afterSpawn !== undefined && !engine.openbw_mission_switch?.(plan.afterSpawn);
  return plan.bullets.map((slots, index) => {
    if (waiting && index > 0) return null;
    if (slots === null) return null;
    let count = 0, total = 0;
    for (const slot of [slots].flat()) {
      const target = engine.openbw_mission_goal(plan.record, slot, 1);
      const current = engine.openbw_mission_goal(plan.record, slot, 0);
      if (target <= 0 || current < 0) return null;
      count += Math.min(current, target);
      total += target;
    }
    return { count, total };
  });
}

export function createObjectivePanel(container, engine, mission) {
  let text, page, nextCheck = 0, rows = [];
  return (next, visible) => {
    const id = engine.openbw_mission_objective_id?.();
    if (next !== text || page !== id) {
      text = next;
      page = id;
      nextCheck = 0;
      rows = [];
      container.replaceChildren();
      container.scrollTop = 0;
      for (const line of text.split('\n')) {
        const value = line.trim();
        if (!value) continue;
        if (/^[-•]\s*\S/.test(value) && value !== '-OR-') {
          const row = document.createElement('div');
          row.className = 'objective-line';
          const label = document.createElement('span');
          label.textContent = value.slice(1).trim();
          const status = document.createElement('span');
          status.className = 'objective-progress';
          status.setAttribute('role', 'img');
          row.append(label, status);
          rows.push({label, status});
          container.append(row);
        } else if (rows.length && /^\s/.test(line) && value !== '-OR-') {
          rows.at(-1).label.append(` ${value}`);
        } else {
          const heading = document.createElement('div');
          heading.className = 'objective-heading';
          heading.textContent = value;
          container.append(heading);
        }
      }
    }
    if (!visible) { nextCheck = 0; return; }
    const now = performance.now();
    if (now < nextCheck) return;
    nextCheck = now + 250;
    const progress = objectiveProgress(engine, mission, page, rows.length);
    rows.forEach(({status}, index) => {
      const value = progress[index];
      if (!value) {
        if (status.textContent) {
          status.textContent = '';
          status.removeAttribute('aria-label');
          status.classList.remove('met');
        }
        return;
      }
      const {count, total} = value;
      const met = count === total;
      const message = (total > 1 ? `${count}/${total}` : '') + (met ? ' ✓' : '');
      if (status.textContent === message) return;
      status.textContent = message;
      status.ariaLabel = `${count} of ${total}${met ? ', requirement met' : ''}`;
      status.classList.toggle('met', met);
    });
  };
}
const operations = {
  terran: ['Establish an outpost and train a Marine force.', 'Scout the station and clear the infestation.',
    'Fortify your perimeter and hold until evacuation.', 'Search the installation for intelligence.',
    'Break through to the rebels and rally their troops.', 'Reach the downed cruiser with a rescue force.',
    'Escort the emitter to its destination.', 'Deploy your fleet and break the planetary defenses.',
    'Keep the Swarm alive while fighting the Protoss.', 'Break the blockade and open an escape route.'],
  zerg: ['Grow a hive and protect the chrysalis.', 'Move the chrysalis across hostile territory.',
    'Expand on Char and confront the Dominion.', 'Defend the chrysalis as the Terrans close in.',
    'Infiltrate the research vessel.', 'Hunt the elusive Protoss on Char.',
    'Bring a rogue brood under control.', 'Find the Dark Templar before they escape.',
    'Secure the crystal on Aiur.', 'Prepare a foothold for the Overmind.'],
  protoss: ['Reinforce the defenders on Aiur.', 'Lead a strike against the invading broods.',
    'Secure the high ground against the Swarm.', 'Search Char for the missing fleet commander.',
    'Fight through to the installation.', 'Explore the installation and find the Dark Templar.',
    'Return to Aiur and confront the Conclave.', 'Free Tassadar from captivity.',
    'Use the Dark Templar against the Cerebrates.', 'Coordinate the final assault on the Overmind.'],
  bwprotoss: ['Reach the warp gate on Aiur.', 'Establish a base on Shakuras.',
    'Secure the ancient temple.', 'Retrieve the Uraj crystal.', 'Break through the orbital blockade.',
    'Search Char for the second crystal.', 'Confront the rebellion on Shakuras.', 'Activate the temple and hold the line.'],
  bwterran: ['Establish a foothold against the Dominion.', 'Seize the ships at the orbital docks.',
    'Locate the psi disruptor.', 'Choose which defenses to disable on Korhal.', 'Assault the imperial capital.',
    'Pursue the fleeing emperor.', 'Investigate the disruptor facility.', 'Secure the Overmind for the expedition.'],
  bwzerg: ['Regain control of the scattered broods.', 'Strike the psi disruptor.', 'Gather resources for the coming campaign.',
    'Drive the expedition from Korhal.', 'Turn on your former allies.', 'Protect the broods from the counterattack.',
    'Infiltrate the Protoss defenses.', 'Bring the Dark Templar to the Overmind.', 'Race the defenders on Shakuras.',
    'Defend your position against the combined fleets.'],
};

function synopsis(id) {
  if (id === 'tutorial') return 'Learn how to gather resources, build a base and give orders.';
  if (id === 'bwzergbonus') return 'Investigate a remote research facility.';
  return operations[id.slice(0,-2)]?.[Number(id.slice(-2))-1];
}

export function missionRecord(id) {
  try { return JSON.parse(localStorage.getItem(key(id))) || {}; }
  catch (error) { console.warn('Mission record unavailable', error); return {}; }
}

export function updateRecord(id, fields) {
  try {
    const record = missionRecord(id);
    if (fields.last) record.best = Math.min(record.best ?? Infinity, fields.last.seconds);
    localStorage.setItem(key(id), JSON.stringify({...record, ...fields}));
  } catch (error) { console.warn('Mission record not saved', error); }
}

function presentHighlights(stats, seconds, recordId, victory) {
  const panel = $('go-highlights');
  panel.replaceChildren();
  const [, , , units, buildings, minerals, gas, score, lost, kills] = stats || [];
  const last = {seconds, units, buildings, minerals, gas, score, lost, kills};
  if (stats && recordId && victory) updateRecord(recordId, {last});
  const highlights = [['Time', clock(seconds)], ['Trained', units], ['Buildings', buildings],
    ['Lost', lost], ['Kills', kills], ['Score', score]];
  for (const [name, value] of highlights) {
    if (value == null) continue;
    const tile = document.createElement('div'), count = document.createElement('strong');
    count.textContent = value;
    tile.append(count, name);
    panel.append(tile);
  }
}

function presentStatistics(players) {
  const races = ['Zerg', 'Terran', 'Protoss'];
  const colors = ['#f40404', '#0c48cc', '#2cb494', '#88409c', '#f88c14', '#703014', '#cce0d0', '#fcfc38'];
  const columns = ['Player', 'Units', 'Buildings', 'Minerals', 'Gas', 'Score'];
  const table = $('go-stats');
  table.replaceChildren();
  const header = table.createTHead().insertRow();
  for (const name of columns) {
    const label = document.createElement('th');
    label.scope = 'col';
    label.textContent = name;
    header.append(label);
  }
  const body = table.createTBody();
  for (const [me, race, color, ...values] of players) {
    const row = body.insertRow();
    if (me) row.className = 'me';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = colors[color] || '#888';
    row.insertCell().append(swatch, races[race] || 'Player');
    for (let i = 1; i < columns.length; ++i) {
      const cell = row.insertCell();
      cell.dataset.label = columns[i];
      cell.textContent = values[i - 1];
    }
  }

  // Measure the rendered rows on rotation, including the stacked portrait layout.
  const panel = $('go-table'), pager = $('go-pages'), rows = [...body.rows];
  let first = 0, perPage = rows.length;
  const showPage = page => {
    const count = Math.ceil(rows.length / perPage);
    first = ((page + count) % count) * perPage;
    const last = Math.min(first + perPage, rows.length);
    rows.forEach((row, i) => { row.hidden = i < first || i >= last; });
    $('go-page').textContent = first + 1 === last ? `Player ${last} of ${rows.length}`
      : `Players ${first + 1}–${last} of ${rows.length}`;
  };
  $('go-prev').onclick = () => showPage(first / perPage - 1);
  $('go-more').onclick = () => showPage(first / perPage + 1);
  const observer = new ResizeObserver(() => {
    if (panel.hidden || !panel.clientHeight || !rows.length) return;
    rows.forEach(row => { row.hidden = false; });
    pager.hidden = table.offsetHeight <= panel.clientHeight;
    const available = panel.clientHeight - pager.offsetHeight - table.tHead.offsetHeight;
    const rowHeight = Math.max(...rows.map(row => row.getBoundingClientRect().height));
    perPage = pager.hidden ? rows.length : Math.max(1, Math.floor(available / rowHeight));
    showPage(Math.floor(first / perPage));
  });
  observer.observe(panel);
  $('gameover').addEventListener('close', () => observer.disconnect(), {once: true});
}

export function presentResult(players, seconds, recordId, victory) {
  presentHighlights(players.find(([me]) => me), seconds, recordId, victory);
  presentStatistics(players);
  const tabs = [...$('go-tabs').children];
  for (const tab of tabs) {
    tab.onclick = () => {
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
        $(item.getAttribute('aria-controls')).hidden = !selected;
      }
    };
  }
  $('go-tabs').hidden = !players.length;
  const dialog = $('gameover');
  // Looking at the map permanently leaves the results and replay controls.
  dialog.oncancel = event => event.preventDefault();
  dialog.showModal();
}

export function describeMission(id, assetId, title) {
  const {objective, last, best} = missionRecord(assetId);
  const panel = $('mission-dossier');
  panel.hidden = false;
  panel.open = false;
  const text = objective || synopsis(id) || 'Review your orders in the briefing.';
  panel.querySelector('p').textContent = text;
  panel.querySelector('small').textContent = last ?
    `Best ${clock(best)} · Last win ${clock(last.seconds)} · ${last.units} trained · ${last.buildings} buildings · ${last.score} score` : '';
  $('load-dossier').textContent = `${title} · ${text}`;
  const hue = [...id].reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) % 360, 0);
  for (const el of [$('load-dossier'), $('campaign-launch')]) el.style.setProperty('--sector-hue', `${hue}deg`);
}

export function presentSaves(mission, summaries) {
  for (const radio of $('campaign-missions').querySelectorAll('input')) {
    const name = radio.parentElement.querySelector('.mission-name');
    const count = summaries.filter(s => s.mission === radio.value).length;
    if (count) name.dataset.saves = `${count} save${count === 1 ? '' : 's'}`;
    else delete name.dataset.saves;
  }
  const same = summaries.filter(s => s.mission === mission);
  const button = $('manage-saves');
  button.hidden = !summaries.length;
  button.textContent = `Saved games (${summaries.length})`;
  const dialog = $('save-library'), list = $('campaign-saves');
  const filter = $('filter-saves');
  filter.disabled = !same.length;
  if (!same.length) filter.checked = false;
  filter.onchange = () => {
    for (const row of list.querySelectorAll('[data-mission]'))
      row.hidden = filter.checked && row.dataset.mission !== mission;
  };
  button.onclick = () => { filter.onchange(); dialog.showModal(); };
  $('close-saves').onclick = () => dialog.close();
  if (!summaries.length && dialog.open) dialog.close();
}
