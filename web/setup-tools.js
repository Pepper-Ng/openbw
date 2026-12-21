export function setupLibrary({ maps, read, restore, preview }) {
  const $ = id => document.getElementById(id);
  const select = $('map-select');
  const key = 'openbw-library-v1';
  const status = $('library-status');
  let favorites = new Set(), presets = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    favorites = new Set(saved.favorites || []);
    if (Array.isArray(saved.presets)) presets = saved.presets.filter(row => typeof row?.name === 'string' && row.setup);
  } catch (error) { status.textContent = `Cannot read setups: ${error.message}`; }
  const save = () => {
    try {
      localStorage.setItem(key, JSON.stringify({ favorites: [...favorites], presets }));
      status.textContent = 'Saved in this browser.';
    } catch (error) { status.textContent = `Cannot save setup: ${error.message}`; }
  };
  const render = () => {
    const selected = select.value;
    const query = $('map-filter').value.trim().toLowerCase();
    const sorted = [...select.options].sort((a,b) => {
      const favorite = Number(favorites.has(b.value)) - Number(favorites.has(a.value));
      if (favorite) return favorite;
      if ($('map-sort').value === 'players') {
        const diff = maps.find(m => m.file === a.value).starts - maps.find(m => m.file === b.value).starts;
        if (diff) return diff;
      }
      return a.text.localeCompare(b.text);
    });
    select.replaceChildren(...sorted);
    select.value = selected;
    for (const option of sorted) option.hidden = option.value !== selected && !option.text.toLowerCase().includes(query);
    $('map-favorite').ariaPressed = String(favorites.has(selected));
    $('map-favorite').textContent = favorites.has(selected) ? 'Remove favorite' : 'Favorite map';
  };
  function renderPresets() {
    $('setup-list').replaceChildren(new Option('Select saved setup', ''));
    for (const [i, row] of presets.entries()) $('setup-list').add(new Option(row.name, String(i)));
  }
  $('map-filter').oninput = $('map-sort').onchange = render;
  $('map-favorite').onclick = () => {
    if (!favorites.delete(select.value)) favorites.add(select.value);
    save();
    render();
  };
  $('save-setup').onclick = () => {
    const name = $('setup-name').value.trim();
    if (!name) { status.textContent = 'Enter a name for this setup.'; return; }
    if (presets.some(row => row.name === name) && !confirm(`Replace setup "${name}"?`)) return;
    presets = presets.filter(row => row.name !== name);
    presets.push({ name, setup: read() });
    save();
    renderPresets();
  };
  $('setup-list').onchange = event => {
    const row = presets[event.target.value];
    if (!row) return;
    if (![...select.options].some(option => option.value === row.setup.file && !option.disabled)) {
      status.textContent = 'This setup’s map is unavailable.';
      return;
    }
    restore(row.setup);
    $('setup-name').value = row.name;
    render();
  };
  $('delete-setup').onclick = () => {
    const index = $('setup-list').value;
    if (!presets[index] || !confirm(`Delete setup "${presets[index].name}"?`)) return;
    presets.splice(Number(index), 1);
    save();
    renderPresets();
  };
  $('preview-map').onclick = async event => {
    const file = select.value, button = event.currentTarget;
    button.disabled = true;
    status.textContent = 'Loading game data for preview…';
    try {
      const image = await preview(file);
      if (select.value !== file) return;
      const canvas = $('map-preview');
      canvas.width = image.width; canvas.height = image.height;
      canvas.getContext('2d').putImageData(image, 0, 0);
      canvas.hidden = false;
      status.textContent = 'Terrain preview';
    } catch (error) { status.textContent = `Cannot preview: ${error.message}`; }
    finally { button.disabled = false; }
  };
  select.addEventListener('change', render);
  renderPresets();
  render();
}

export function setupLobbyChat(getMesh, getPlayer) {
  const log = document.getElementById('lobby-chat-log');
  const input = document.getElementById('lobby-chat-input');
  const latency = document.getElementById('lobby-latency');
  let timer;
  function append(player, text) {
    const row = document.createElement('p');
    row.textContent = `${player ? `Player ${player + 1}` : 'Host'}: ${text}`;
    log.append(row);
    while (log.childElementCount > 50) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  document.getElementById('lobby-chat').onsubmit = event => {
    event.preventDefault();
    const text = input.value.trim();
    const mesh = getMesh();
    if (!text || !mesh) return;
    mesh.sendControl({ t: 'lobby-chat', text });
    append(getPlayer(), text);
    input.value = '';
  };
  async function measure() {
    const mesh = getMesh();
    if (!mesh) return;
    const peers = await Promise.all([...mesh.links].map(async ([slot, record]) => {
      if (!record.open || !record.link.pc) return '';
      try {
        const reports = await record.link.pc.getStats();
        const pair = [...reports.values()].find(report => report.type === 'candidate-pair' && report.nominated &&
          report.state === 'succeeded' && Number.isFinite(report.currentRoundTripTime));
        if (pair) return `P${slot + 1}: ${Math.round(pair.currentRoundTripTime * 1000)} ms`;
      } catch (error) { console.warn('Peer statistics unavailable', error); }
      return `P${slot + 1}: connected`;
    }));
    if (mesh === getMesh() && timer) latency.textContent = peers.filter(Boolean).join(' · ');
  }
  return {
    receive(player, text) { if (typeof text === 'string' && text.trim() && text.length <= 200) append(player, text); },
    start() { if (!timer) { timer = setInterval(measure, 2500); measure(); } },
    clear() { clearInterval(timer); timer = null; latency.textContent = input.value = ''; log.replaceChildren(); },
  };
}
