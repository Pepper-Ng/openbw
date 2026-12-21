// Keep optional overlays off the simulation clock and limit their DOM updates.
export function createPlayTools(x, options, notify, recall, tickRate) {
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
  function sync(container, workerCount, groups) {
    const signature = `${workerCount}:${groups.join(',')}`;
    if (container.dataset.snapshot === signature) return;
    container.dataset.snapshot = signature;
    container.replaceChildren();
    if (workerCount) container.append(button(`Idle: ${workerCount}`, 'Select next idle worker', idle));
    groups.forEach((value, index) => {
      const count = value & 255, health = value >> 8;
      if (!count) return;
      const key = button(`${index} · ${count}`, `Group ${index}: ${count} units, ${health}% HP`, () => recall(index));
      key.style.setProperty('--hp', `${health}%`);
      container.append(key);
    });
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
    const showMenu = !!overview.getClientRects().length || !overview.closest('[data-menu-page]').hidden;
    const workers = showMenu || prefs.workers === 'pinned' ? x.openbw_idle_workers?.(0) : 0;
    const groups = showMenu || prefs.groups === 'pinned'
      ? Array.from({ length: 10 }, (_, i) => x.openbw_group_info?.(i) || 0) : [];
    if (showMenu) sync(overview, workers, groups);
    sync(pinned, prefs.workers === 'pinned' && workers, prefs.groups === 'pinned' ? groups : []);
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
