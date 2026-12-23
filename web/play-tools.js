// Keep optional overlays off the simulation clock and limit their DOM updates.
export function createPlayTools(x, options, notify, recall, tickRate, {read, iconURL, solo, interactive}) {
  const pinned = document.getElementById('play-shortcuts');
  const overview = document.getElementById('group-overview');
  const metrics = document.getElementById('play-metrics');
  const positions = new Map();
  const idle = () => {
    if (!x.openbw_idle_workers?.(1)) notify('No idle workers');
  };
  function action(id) {
    if (id === 'ui:idle-worker') idle();
    else if (id.startsWith('ui:camera-')) {
      const [, operation, slot] = id.split(':');
      const current = [x.openbw_camera(0), x.openbw_camera(1)];
      const point = positions.get(slot);
      if (operation === 'camera-save') {
        positions.set(slot, current);
        notify(`Camera ${Number(slot) - 1} saved`);
      } else if (point) x.openbw_pan(point[0] - current[0], point[1] - current[1]);
      else notify('Save this camera position first');
    } else return false;
    return true;
  }

  function button(text, title, click) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.ariaLabel = el.title = title;
    el.onclick = click;
    return el;
  }
  const history = document.getElementById('attack-history');
  let lastActivity = performance.now(), lastAttacks = '';
  const activity = () => { lastActivity = performance.now(); };
  for (const type of ['pointerdown','pointermove','keydown','wheel']) window.addEventListener(type, activity, {passive:true});
  const readActivity = id => x.openbw_activity ? read(x.openbw_activity(id)).trim() : '';
  function updateAttacks(prefs, now) {
    const attacks = readActivity(-2);
    if (lastAttacks === attacks) return;
    lastAttacks = attacks;
    history.replaceChildren();
    history.hidden = !attacks;
    if (!attacks) return;
    const label = document.createElement('strong');
    label.textContent = 'Recent attacks';
    history.append(label);
    attacks.split('\n').reverse().forEach((line, i) => {
      const [xPos,yPos] = line.split('\t').map(Number);
      const jump = () => x.openbw_center_at(xPos,yPos);
      history.append(button(i ? `−${i}` : 'Latest', `Center on attack at ${xPos}, ${yPos}`, jump));
      if (!i && solo && prefs.eventCamera === 'on' && now - lastActivity > 5000 && interactive() &&
          x.openbw_cursor() === 0 && !document.hidden) jump();
    });
  }
  function composition(text) {
    const counts = new Map();
    for (const line of text.split('\n')) {
      const name = line.split('\t')[1];
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return [...counts].map(([name,n]) => `${n} ${name}`).join(', ');
  }
  function sync(container, workerCount, groups, members, production = '') {
    const signature = `${workerCount}:${groups.join(',')}:${members.join(';')}:${production}`;
    if (container.dataset.snapshot === signature) return;
    container.dataset.snapshot = signature;
    container.replaceChildren();
    if (workerCount) container.append(button(`Idle: ${workerCount}`, 'Select next idle worker', idle));
    groups.forEach((value, index) => {
      const count = value & 255, health = value >> 8;
      if (!count) return;
      const title = `Group ${index}: ${composition(members[index])}, ${health}% HP`;
      const key = button(`${index} · ${count}`, title, () => recall(index));
      const icon = new Image();
      icon.alt = '';
      icon.src = iconURL(parseInt(members[index],10));
      key.prepend(icon);
      if (container === overview) key.append(` · ${composition(members[index])}`);
      let hold, inspected = false;
      key.onpointerdown = () => {
        inspected = false;
        hold = setTimeout(() => { inspected = true; notify(title); }, options.resolved.holdMs);
      };
      key.onpointerup = key.onpointercancel = key.onpointerleave = () => clearTimeout(hold);
      key.onclick = () => { if (!inspected) recall(index); };
      key.style.setProperty('--hp', `${health}%`);
      container.append(key);
    });
    if (production) {
      const summary = composition(production);
      container.append(button(`Training: ${production.split('\n').length}`, summary, () => notify(summary)));
    }
    container.hidden = !container.childElementCount;
  }

  let nextUpdate = 0, since = performance.now(), frames = 0, total = 0, lastTick = 0;
  function frame(start) {
    const now = performance.now();
    frames++;
    total += now - start;
    if (now < nextUpdate) return;
    nextUpdate = now + 300;
    const prefs = options.resolved;
    const showMenu = !overview.closest('[data-menu-page]').hidden;
    if (showMenu || prefs.eventCamera === 'on') updateAttacks(prefs, now);
    const workers = showMenu || prefs.workers === 'pinned' ? x.openbw_idle_workers?.(0) : 0;
    const groups = showMenu || prefs.groups === 'pinned'
      ? Array.from({ length: 10 }, (_, i) => x.openbw_group_info?.(i) || 0) : [];
    const members = groups.map((n,i) => n ? readActivity(i) : '');
    if (showMenu) sync(overview, workers, groups, members);
    const visible = groups.map((n,i) => (i || 10) <= Number(prefs.groupCount) ? n : 0);
    sync(pinned, prefs.workers === 'pinned' && workers, prefs.groups === 'pinned' ? visible : [], members,
      prefs.production === 'on' ? readActivity(-1) : '');
    if (now - since < 900) return;
    const tick = x.openbw_frame(), stats = [];
    if (prefs.elapsed === 'on') {
      const seconds = Math.floor(tick / tickRate);
      stats.push(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
    }
    if (prefs.diagnostics === 'on') {
      const seconds = (now - since) / 1000;
      stats.push(`${Math.round(frames / seconds)} FPS`, `${Math.round((tick - lastTick) / seconds)} ticks/s`,
        `${(total / frames).toFixed(1)} ms render`, `${(1000 * seconds / frames).toFixed(1)} ms frame`);
    }
    metrics.hidden = !stats.length;
    if (stats.length) metrics.textContent = stats.join(' · ');
    since = now;
    lastTick = tick;
    total = frames = 0;
  }
  return { action, frame };
}
