import { resolveCampaignMission } from './campaign-variants.js';

export const campaignSaveVersion = 1;
export const campaignSaveKeys = ['slot:1', 'slot:2', 'slot:3'];

const validMission = value => /^(?:tutorial|(?:terran|zerg|protoss)(?:0[1-9]|10)|bwprotoss0[1-8]|bwterran0[1-8]|bwzerg(?:0[1-9]|10|bonus))$/.test(value);
const validKey = value => campaignSaveKeys.includes(value) || typeof value === 'string' &&
  /^(auto|older|oldest|quick):/.test(value) && validMission(value.slice(value.indexOf(':') + 1));
const integer = (value, maximum) => Number.isInteger(value) && value >= 0 && value <= maximum;

function fingerprint(value) {
  const text = JSON.stringify(value);
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export function sealCampaignSave(payload) {
  const value = { ...payload, version: campaignSaveVersion };
  delete value.integrity;
  return { ...value, integrity: fingerprint(value) };
}

export function validateCampaignSave(value, expected = null, { allowEngineMismatch = false } = {}) {
  if (value?.name !== undefined && (typeof value.name !== 'string' || value.name.length > 60)) throw new Error('Invalid save name.');
  if (!value || value.version !== campaignSaveVersion || !validMission(value.mission) || typeof value.title !== 'string' || value.title.length > 200 || !integer(value.ticks, 2000000) || !integer(value.frame, value.ticks + 8) || !integer(value.checksum, 0xffffffff) || !Number.isFinite(value.savedAt) || value.savedAt <= 0) throw new Error('Invalid saved game.');
  const variant = value.variant === undefined ? '' : value.variant;
  if (resolveCampaignMission(value.mission, variant).scenario !== variant) throw new Error('Invalid saved game variant.');
  if (!/^[a-f0-9]{64}$/.test(value.packHash) || !/^[a-f0-9]{64}$/.test(value.engineHash) || !Array.isArray(value.assetHashes) || value.assetHashes.length !== 3 || value.assetHashes.some(hash => !/^[a-f0-9]{14}$/.test(hash))) throw new Error('Invalid saved game compatibility data.');
  if (!Array.isArray(value.turns) || value.turns.length > 100000) throw new Error('Invalid saved game commands.');
  let previous = -1, total = 0;
  for (const turn of value.turns) {
    if (!integer(turn.tick, value.ticks - 1) || turn.tick < previous || !Array.isArray(turn.bytes) || turn.bytes.length === 0 || turn.bytes.length > 65536 || turn.bytes.some(byte => !integer(byte, 255))) throw new Error('Invalid saved game command batch.');
    previous = turn.tick;
    total += turn.bytes.length;
    if (total > 8 * 1048576) throw new Error('Saved command history exceeds the supported size.');
  }
  if (!value.view || !Array.isArray(value.view.camera) || value.view.camera.length !== 2 || value.view.camera.some(position => !integer(position, 65536)) || !Array.isArray(value.view.selection) || value.view.selection.length > 12 || value.view.selection.some(id => !integer(id, 65535))) throw new Error('Invalid saved game view.');
  if (value.caption && (typeof value.caption.text !== 'string' || value.caption.text.length > 16000 || typeof value.caption.speaker !== 'string' || value.caption.speaker.length > 200 || !integer(value.caption.remaining, 100000))) throw new Error('Invalid saved game caption.');
  const payload = { ...value };
  delete payload.integrity;
  if (value.integrity !== fingerprint(payload)) throw new Error('Saved game integrity check failed.');
  if (expected) {
    if (value.mission !== expected.mission || variant !== (expected.variant || '')) throw new Error('This save belongs to a different mission or variant.');
    if (value.packHash !== expected.packHash) throw new Error('This save needs the original mission data.');
    if (expected.assetHashes?.length !== value.assetHashes.length || value.assetHashes.some((hash, index) => hash !== expected.assetHashes[index])) throw new Error('This save needs the original game data files.');
    if (!allowEngineMismatch && value.engineHash !== expected.engineHash) throw new Error('This save requires the engine build that created it.');
  }
  return value;
}

export function verifyCampaignReplay(save, frame, checksum, turns) {
  if (turns !== save.turns.length || frame !== save.frame || (checksum >>> 0) !== save.checksum)
    throw new Error('The replay did not match the saved game.');
}

let database;
function openDatabase() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('openbw-campaign-saves', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('games');
      request.result.createObjectStore('summaries');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = null; };
      resolve(request.result);
    };
    request.onerror = () => { database = null; reject(request.error); };
    request.onblocked = () => { database = null; reject(new Error('Saved-game storage is blocked by another tab.')); };
  });
  return database;
}

function finished(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error || new Error('Saved-game storage failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Saved-game storage was interrupted.'));
  });
}

export async function writeCampaignSave(key, value, expectedSavedAt, thumbnail = '') {
  if (!validKey(key)) throw new Error('Invalid saved game slot.');
  validateCampaignSave(value);
  if (!campaignSaveKeys.includes(key) && !key.endsWith(`:${value.mission}`)) throw new Error('Save mission mismatch.');
  const db = await openDatabase();
  const transaction = db.transaction(['games', 'summaries'], 'readwrite');
  const done = finished(transaction);
  const summaries = transaction.objectStore('summaries');
  const games = transaction.objectStore('games');
  function rotate(from, to) {
    const game = games.get(from);
    const summary = summaries.get(from);
    summary.onsuccess = () => {
      if (!game.result || !summary.result) return;
      games.put(game.result, to);
      summaries.put({ ...summary.result, key: to }, to);
    };
  }
  const existing = summaries.get(key);
  let writeError = null;
  existing.onsuccess = () => {
    try {
      // The slot can change in another tab while the confirmation prompt is open.
      if (expectedSavedAt !== undefined && (existing.result?.savedAt ?? null) !== expectedSavedAt)
        throw new Error('This slot changed. Check the current save before trying again.');
      if (existing.result?.savedAt > value.savedAt) throw new Error('A newer save already exists. It was kept.');
      if (key.startsWith('auto:') && existing.result) {
        // Schedule both reads before any writes. The entire rotation commits atomically.
        rotate(`older:${value.mission}`, `oldest:${value.mission}`);
        rotate(key, `older:${value.mission}`);
      }
      games.put(value, key);
      summaries.put({ key, version: value.version, mission: value.mission, ...(value.variant ? { variant: value.variant } : {}),
        title: value.title, name: value.name, thumbnail, savedAt: value.savedAt, frame: value.frame, engineHash: value.engineHash }, key);
    } catch (error) { writeError = error; transaction.abort(); }
  };
  try { await done; } catch (error) { throw writeError || error; }
}

export async function readCampaignSave(key) {
  if (!validKey(key)) throw new Error('Invalid saved game slot.');
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('games').objectStore('games').get(key);
    request.onsuccess = () => {
      try { resolve(request.result ? validateCampaignSave(request.result) : null); }
      catch (error) { reject(error); }
    };
    request.onerror = () => reject(request.error);
  });
}

export async function listCampaignSaves() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('summaries').objectStore('summaries').getAll();
    request.onsuccess = () => resolve(request.result.filter(value => validKey(value.key) && validMission(value.mission)).sort((first, second) => second.savedAt - first.savedAt));
    request.onerror = () => reject(request.error);
  });
}

export async function deleteCampaignSave(key) {
  if (!validKey(key)) throw new Error('Invalid saved game slot.');
  const db = await openDatabase();
  const transaction = db.transaction(['games', 'summaries'], 'readwrite');
  const done = finished(transaction);
  transaction.objectStore('games').delete(key);
  transaction.objectStore('summaries').delete(key);
  await done;
}
