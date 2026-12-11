'use strict';
// Player data and Discord <-> Roblox links.
// Player files use the same JSON the Roblox script writes (Balance, Items,
// Bank, DailyClaim...), keyed by Roblox UserId, so both sides share them.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
// A Windows path (C:/...) in .env on a Linux host would silently point at a new,
// empty folder, so it is ignored there.
let configured = process.env.PLAYERS_DIR;
if (configured && process.platform !== 'win32' && /^[a-z]:/i.test(configured)) {
  console.warn(`PLAYERS_DIR=${configured} is a Windows path but this host is not Windows. Using data/players instead; remove that line from .env.`);
  configured = '';
}
const PLAYERS_DIR = configured ? path.resolve(configured) : path.join(DATA_DIR, 'players');
const LINKS_FILE = path.join(DATA_DIR, 'links.json');

const STARTING_BALANCE = 1000;
const LOCK_SECONDS = 90; // a player counts as "in Roblox" this long after the script last claimed them

fs.mkdirSync(PLAYERS_DIR, { recursive: true });

// Locks: while the script has a player loaded, only the script may change them.
const locks = new Map(); // robloxId -> expiry (ms)

function lock(robloxId) {
  locks.set(String(robloxId), Date.now() + LOCK_SECONDS * 1000);
}

function unlock(robloxId) {
  locks.delete(String(robloxId));
}

function isLocked(robloxId) {
  const until = locks.get(String(robloxId));
  return until !== undefined && until > Date.now();
}

function playerFile(robloxId) {
  return path.join(PLAYERS_DIR, `${String(robloxId).replace(/[^0-9]/g, '')}.json`);
}

function atomicWrite(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function readPlayer(robloxId) {
  const file = playerFile(robloxId);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (itemHooks && data && Array.isArray(data.Items)) data.Items.forEach(itemHooks.apply);
    return data;
  } catch (error) {
    fs.copyFileSync(file, `${file}.corrupt`);
    console.error(`Player file ${file} is damaged, copy kept as .corrupt`);
    return null;
  }
}

function writePlayer(robloxId, data) {
  atomicWrite(playerFile(robloxId), JSON.stringify(data));
}

function allPlayerIds() {
  return fs
    .readdirSync(PLAYERS_DIR)
    .filter((name) => /^\d+\.json$/.test(name))
    .map((name) => name.slice(0, -5));
}

// Links ------------------------------------------------------------------------

let links = { discordToRoblox: {}, robloxToDiscord: {}, names: {} };

try {
  if (fs.existsSync(LINKS_FILE)) {
    links = { ...links, ...JSON.parse(fs.readFileSync(LINKS_FILE, 'utf8')) };
  }
} catch (error) {
  console.error('links.json is damaged, starting with no links', error);
}

function saveLinks() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWrite(LINKS_FILE, JSON.stringify(links));
}

const pendingCodes = new Map(); // code -> { discordId, expires }

// Codes are three plain words (Roblox's chat filter hides random letters and
// numbers but leaves ordinary words alone).
const CODE_WORDS = [
  'apple', 'river', 'moon', 'tiger', 'cloud', 'maple', 'ocean', 'piano', 'garden', 'candle',
  'rabbit', 'silver', 'forest', 'castle', 'violin', 'sunset', 'pencil', 'dragon', 'meadow', 'island',
  'basket', 'orange', 'lantern', 'turtle', 'pillow', 'rocket', 'bridge', 'cookie', 'jungle', 'marble',
  'planet', 'window', 'butter', 'canyon', 'falcon', 'harbor', 'jacket', 'kitten', 'lemon', 'mirror',
  'napkin', 'otter', 'pepper', 'quiet', 'ribbon', 'spoon', 'tunnel', 'umbrella', 'velvet', 'walnut',
  'yellow', 'zebra', 'anchor', 'banana', 'compass', 'desert', 'engine', 'feather', 'glacier', 'honey',
  'igloo', 'jelly', 'kettle', 'ladder', 'magnet', 'noodle', 'orchid', 'parrot', 'quilt', 'radish',
  'saddle', 'teapot', 'unicorn', 'valley', 'whistle', 'yogurt', 'zipper', 'acorn', 'blanket', 'cactus',
  'dolphin', 'eagle', 'fiddle', 'goblet', 'hammer', 'ivory', 'jigsaw', 'koala', 'lizard', 'muffin',
  'nutmeg', 'oyster', 'puzzle', 'quartz', 'sparrow', 'thunder', 'violet', 'willow', 'pumpkin', 'toast',
];

function normalizeCode(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)
    .join('-');
}

function createCode(discordId) {
  for (const [code, entry] of pendingCodes) {
    if (entry.discordId === discordId || entry.expires < Date.now()) pendingCodes.delete(code);
  }
  let code;
  do {
    const words = new Set();
    while (words.size < 3) words.add(CODE_WORDS[crypto.randomInt(CODE_WORDS.length)]);
    code = [...words].join('-');
  } while (pendingCodes.has(code));
  pendingCodes.set(code, { discordId, expires: Date.now() + 10 * 60 * 1000 });
  return code;
}

// Called by the Roblox script when a player says !link word word word.
function redeemCode(codeText, robloxId, name) {
  const code = normalizeCode(codeText);
  const entry = pendingCodes.get(code);
  if (!entry || entry.expires < Date.now()) {
    console.log(`Link attempt "${code}" failed (${pendingCodes.size} codes waiting: ${[...pendingCodes.keys()].join(', ') || 'none'})`);
    if (code.split('-').length < 3) {
      return { ok: false, error: 'The script only sent part of the code. Re-run LocalLuck so it has the new !link command.' };
    }
    return { ok: false, error: 'That code is wrong or expired. Run /link again and use the new words.' };
  }

  const roblox = String(robloxId);
  if (isProfile(roblox)) return { ok: false, error: 'That is not a Roblox account.' };
  if (links.robloxToDiscord[roblox] && links.robloxToDiscord[roblox] !== entry.discordId) {
    return { ok: false, error: 'That Roblox account is already linked to another Discord account.' };
  }

  const old = links.discordToRoblox[entry.discordId];
  if (old) delete links.robloxToDiscord[old];

  links.discordToRoblox[entry.discordId] = roblox;
  links.robloxToDiscord[roblox] = entry.discordId;
  links.names[roblox] = name || roblox;
  saveLinks();
  pendingCodes.delete(code);

  return { ok: true, discordId: entry.discordId };
}

function unlinkDiscord(discordId) {
  const roblox = links.discordToRoblox[discordId];
  if (!roblox) return false;
  delete links.discordToRoblox[discordId];
  delete links.robloxToDiscord[roblox];
  saveLinks();
  return true;
}

// Linking is optional. A Discord user who has not linked gets a bot profile with
// its own number, far above any Roblox UserId (and still exact in Lua), so every
// system, the script included, treats it like any other player.
const PROFILE_BASE = 9000000000000;

function profileOf(discordId) {
  const id = String(discordId);
  links.profiles = links.profiles || {};
  if (!links.profiles[id]) {
    links.profileCount = (links.profileCount || 0) + 1;
    links.profiles[id] = String(PROFILE_BASE + links.profileCount);
    saveLinks();
  }
  return links.profiles[id];
}

// The linked Roblox UserId, or null.
const linkedOf = (discordId) => links.discordToRoblox[discordId] || null;
const isProfile = (playerId) => Number(playerId) > PROFILE_BASE;

// The Discord user behind a player id, including the old profile of someone who
// has linked since, or null. Creates nothing.
const ownerOf = (playerId) => links.robloxToDiscord[String(playerId)] || Object.keys(links.profiles || {}).find((discordId) => links.profiles[discordId] === String(playerId)) || null;

// The player id a Discord user plays as: their linked account, else their profile.
function robloxOf(discordId) {
  return linkedOf(discordId) || profileOf(discordId);
}

// The Discord user playing as this id right now, or null.
function discordOf(playerId) {
  const id = String(playerId);
  if (links.robloxToDiscord[id]) return links.robloxToDiscord[id];
  const owner = Object.keys(links.profiles || {}).find((discordId) => links.profiles[discordId] === id);
  return owner && !linkedOf(owner) ? owner : null;
}

// Remembers a profile's Discord name, for leaderboards.
function setProfileName(discordId, name) {
  if (linkedOf(discordId) || !name) return;
  const id = profileOf(discordId);
  if (links.names[id] === name) return;
  links.names[id] = name;
  saveLinks();
}

function nameOf(robloxId) {
  const data = readPlayer(robloxId);
  return (data && data.Name) || links.names[String(robloxId)] || `Player ${robloxId}`;
}

// Bot-side edits -----------------------------------------------------------------

// Edits made while the player is in the Roblox server ------------------------------
// The script keeps the player's data in memory, so the bot can't just rewrite
// the file. Instead every edit made while the script has the player becomes
// small "ops" (coin change, daily claim, items sold) in a queue. The bot also
// writes them into the file straight away, so /bal is right immediately. The
// script polls the queue (POST /poll), applies the ops to its memory and tells
// us which it applied (the "applied" list on its next save). Ops the script
// has not applied are applied to whatever it saves, so nothing is lost.

const PENDING_FILE = path.join(DATA_DIR, 'pending.json');
let pending = {}; // robloxId -> [{ id, op }]
let opCounter = 0;

try {
  if (fs.existsSync(PENDING_FILE)) pending = JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8'));
} catch (error) {
  console.error('pending.json is damaged, starting empty');
}

function savePending() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWrite(PENDING_FILE, JSON.stringify(pending));
}

// Gives items ids and puts them in the inventory. When the inventory is full
// the item is sold for its value instead, like the script does.
let capProvider = null;
const setCapProvider = (fn) => { capProvider = fn; };
// Inventory size for a player: the base plus bought storage.
const capFor = (discordId, base) => (capProvider ? capProvider(discordId, Number(base) || 100) : Number(base) || 100);

// Cases a player can open at once: the base plus Case Opener ranks.
let multiProvider = null;
const setMultiCapProvider = (fn) => { multiProvider = fn; };
const multiCapFor = (discordId, loaded) => {
  const multi = (loaded && loaded.MultiCase) || {};
  const base = Number(multi.BaseCases) || 25;
  return Math.min(Number(multi.MaxCases) || 100, multiProvider ? multiProvider(discordId, base) : base);
};

// Hooks for fixed-supply skins (set by items/seasons.js).
let itemHooks = null;
const setItemHooks = (hooks) => { itemHooks = hooks; };

function addItems(data, items, maxInventory) {
  data.Items = data.Items || [];
  if (!Number.isInteger(data.NextId)) {
    data.NextId = data.Items.reduce((max, item) => Math.max(max, Number(item.Id) || 0), 0) + 1;
  }
  let stored = 0;
  let autoSold = 0;
  for (const item of items) {
    if (itemHooks) itemHooks.onAdd(item);
    if (maxInventory && data.Items.length >= maxInventory) {
      data.Balance = (data.Balance || 0) + (Number(item.Value) || 0);
      autoSold += 1;
      continue;
    }
    data.Items.push({ ...item, Id: data.NextId });
    data.NextId += 1;
    stored += 1;
  }
  return { stored, autoSold };
}

function applyOp(data, op) {
  if (op.t === 'additem') {
    addItems(data, op.items || [], 100);
  } else if (op.t === 'balance') {
    data.Balance = Math.max(0, (data.Balance || 0) + op.amount);
  } else if (op.t === 'bank') {
    data.Bank = data.Bank || { Savings: 0, Debt: 0, Fresh: 0, Tick: 0, Earned: 0, Charged: 0 };
    data.Bank.Savings = Math.max(0, (data.Bank.Savings || 0) + (op.savings || 0));
    data.Bank.Debt = Math.max(0, (data.Bank.Debt || 0) + (op.debt || 0));
    data.Bank.Fresh = Math.max(0, (data.Bank.Fresh || 0) + (op.fresh || 0));
    data.Bank.Charged = Math.max(0, (data.Bank.Charged || 0) + (op.charged || 0));
  } else if (op.t === 'stash') {
    data.Stash = data.Stash || { Cases: {}, Capsules: {} };
    for (const [field, deltas] of [['Cases', op.cases], ['Capsules', op.capsules]]) {
      data.Stash[field] = data.Stash[field] || {};
      for (const [key, change] of Object.entries(deltas || {})) {
        const next = Math.max(0, (data.Stash[field][key] || 0) + change);
        if (next > 0) data.Stash[field][key] = next;
        else delete data.Stash[field][key];
      }
    }
  } else if (op.t === 'itemset') {
    const index = (data.Items || []).findIndex((entry) => entry.Id === op.id);
    if (index >= 0 && op.item && typeof op.item === 'object') data.Items[index] = { ...op.item, Id: op.id };
  } else if (op.t === 'collect') {
    data.Collections = data.Collections || {};
    const collection = data.Collections[op.gacha] || { Owned: {}, Pity: 0, Pulls: 0 };
    collection.Owned = collection.Owned || {};
    for (const [name, change] of Object.entries(op.owned || {})) {
      const next = Math.max(0, (collection.Owned[name] || 0) + change);
      if (next > 0) collection.Owned[name] = next;
      else delete collection.Owned[name];
    }
    collection.Pulls = Math.max(0, (collection.Pulls || 0) + (op.pulls || 0));
    collection.Pity = Math.max(0, (collection.Pity || 0) + (op.pity || 0));
    data.Collections[op.gacha] = collection;
  } else if (op.t === 'caritem') {
    const item = (data.Items || []).find((entry) => entry.Id === op.id);
    if (item && item.RarityKey === 'shop') {
      item.Car = op.car;
      if (typeof op.value === 'number') item.Value = op.value;
    }
  } else if (op.t === 'job') {
    const job = data.Job || { V: 2, Level: 1, Shifts: 0, Total: 0, Earned: 0, Exp: {} };
    job.Total = Math.max(0, (job.Total || 0) + (op.total || 0));
    job.Earned = Math.max(0, (job.Earned || 0) + (op.earned || 0));
    job.Exp = job.Exp && typeof job.Exp === 'object' ? job.Exp : {};
    for (const [industry, amount] of Object.entries(op.exp || {})) job.Exp[industry] = Math.max(0, (job.Exp[industry] || 0) + amount);
    for (const key of ['Role', 'Path', 'Offer']) {
      if (op.set[key] === undefined || op.set[key] === null) delete job[key];
      else job[key] = op.set[key];
    }
    job.Level = op.set.Level || 1;
    job.Shifts = op.set.Shifts || 0;
    data.Job = job;
  } else if (op.t === 'daily') {
    data.DailyClaim = op.time;
  } else if (op.t === 'drop') {
    const ids = new Set(op.ids);
    data.Items = (data.Items || []).filter((item) => !ids.has(item.Id));
  } else if (op.t === 'sell') {
    const ids = new Set(op.ids);
    const sold = (data.Items || []).filter((item) => ids.has(item.Id));
    data.Items = (data.Items || []).filter((item) => !ids.has(item.Id));
    data.Balance = (data.Balance || 0) + sold.reduce((sum, item) => sum + (Number(item.Value) || 0), 0);
  }
}

function snapshot(data) {
  return {
    balance: data.Balance || 0,
    daily: data.DailyClaim,
    bank: {
      savings: (data.Bank && data.Bank.Savings) || 0,
      debt: (data.Bank && data.Bank.Debt) || 0,
      fresh: (data.Bank && data.Bank.Fresh) || 0,
      charged: (data.Bank && data.Bank.Charged) || 0,
    },
    stash: {
      cases: { ...((data.Stash && data.Stash.Cases) || {}) },
      capsules: { ...((data.Stash && data.Stash.Capsules) || {}) },
    },
    job: {
      total: (data.Job && data.Job.Total) || 0,
      earned: (data.Job && data.Job.Earned) || 0,
      exp: { ...((data.Job && data.Job.Exp) || {}) },
      set: JSON.stringify({
        Role: (data.Job && data.Job.Role) || null,
        Path: (data.Job && data.Job.Path) || null,
        Offer: (data.Job && data.Job.Offer) || null,
        Level: (data.Job && data.Job.Level) || 1,
        Shifts: (data.Job && data.Job.Shifts) || 0,
      }),
    },
    edits: new Map((data.Items || []).filter((item) => !item.Car).map((item) => [item.Id, JSON.stringify(item)])),
    collections: JSON.parse(JSON.stringify(data.Collections || {})),
    items: new Map((data.Items || []).map((item) => [item.Id, Number(item.Value) || 0])),
    cars: new Map((data.Items || []).filter((item) => item.Car).map((item) => [item.Id, JSON.stringify({ car: item.Car, value: item.Value })])),
  };
}

function deriveOps(before, data, opts) {
  const after = snapshot(data);
  const drop = Boolean(opts && opts.drop); // removed items left without payment (trades)
  const ops = [];
  const soldIds = [];
  let soldTotal = 0;
  for (const [id, value] of before.items) {
    if (!after.items.has(id)) {
      soldIds.push(id);
      soldTotal += value;
    }
  }
  // Items that are new since the snapshot (their ids are the bot's own, the
  // script gives them real ones when it applies this).
  const added = (data.Items || [])
    .filter((item) => !before.items.has(item.Id))
    .map(({ Id, ...rest }) => rest);
  const delta = after.balance - before.balance - (drop ? 0 : soldTotal);
  if (delta !== 0) ops.push({ t: 'balance', amount: delta });
  if (added.length > 0) ops.push({ t: 'additem', items: added });
  const bank = {
    savings: after.bank.savings - before.bank.savings,
    debt: after.bank.debt - before.bank.debt,
    fresh: after.bank.fresh - before.bank.fresh,
    charged: after.bank.charged - before.bank.charged,
  };
  if (bank.savings || bank.debt || bank.fresh || bank.charged) ops.push({ t: 'bank', ...bank });
  const diff = (from, to) => {
    const out = {};
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const change = (to[key] || 0) - (from[key] || 0);
      if (change) out[key] = change;
    }
    return out;
  };
  const stashCases = diff(before.stash.cases, after.stash.cases);
  const stashCapsules = diff(before.stash.capsules, after.stash.capsules);
  if (Object.keys(stashCases).length || Object.keys(stashCapsules).length) ops.push({ t: 'stash', cases: stashCases, capsules: stashCapsules });
  const exp = {};
  for (const key of new Set([...Object.keys(before.job.exp), ...Object.keys(after.job.exp)])) {
    const change = (after.job.exp[key] || 0) - (before.job.exp[key] || 0);
    if (change) exp[key] = change;
  }
  if (after.job.total !== before.job.total || after.job.earned !== before.job.earned || after.job.set !== before.job.set || Object.keys(exp).length > 0) {
    ops.push({ t: 'job', total: after.job.total - before.job.total, earned: after.job.earned - before.job.earned, exp, set: JSON.parse(after.job.set) });
  }
  for (const key of new Set([...Object.keys(before.collections), ...Object.keys(after.collections)])) {
    const was = before.collections[key] || {};
    const now = after.collections[key] || {};
    const owned = diff(was.Owned || {}, now.Owned || {});
    const pulls = (now.Pulls || 0) - (was.Pulls || 0);
    const pity = (now.Pity || 0) - (was.Pity || 0);
    if (Object.keys(owned).length || pulls || pity) ops.push({ t: 'collect', gacha: key, owned, pulls, pity });
  }
  // Items changed in place (a sticker put on, a nickname).
  for (const [id, text] of after.edits) {
    if (before.edits.has(id) && before.edits.get(id) !== text) ops.push({ t: 'itemset', id, item: JSON.parse(text) });
  }
  for (const [id, text] of after.cars) {
    if (before.cars.has(id) && before.cars.get(id) !== text) {
      const { car, value } = JSON.parse(text);
      ops.push({ t: 'caritem', id, car, value });
    }
  }
  if (after.daily !== before.daily) ops.push({ t: 'daily', time: after.daily });
  if (soldIds.length > 0) ops.push({ t: drop ? 'drop' : 'sell', ids: soldIds });
  return ops;
}

function enqueue(roblox, ops) {
  if (ops.length === 0) return;
  const key = String(roblox);
  pending[key] = pending[key] || [];
  for (const op of ops) pending[key].push({ id: `${Date.now()}-${opCounter++}`, op });
  savePending();
}

// Ops waiting for the script, for the players it asks about.
function pendingFor(ids) {
  const result = {};
  for (const id of ids) {
    const list = pending[String(id)];
    if (list && list.length > 0) result[String(id)] = list;
  }
  return result;
}

// The script saved player `id`. Drop the ops it says it applied and apply the
// rest onto what it saved (it has not seen them yet).
function mergePending(id, data, applied, final) {
  const key = String(id);
  const list = pending[key];
  if (!list || list.length === 0) return;
  const done = new Set(applied || []);
  const keep = [];
  for (const entry of list) {
    if (done.has(entry.id)) continue;
    applyOp(data, entry.op);
    keep.push(entry);
  }
  if (final) delete pending[key];
  else if (keep.length > 0) pending[key] = keep;
  else delete pending[key];
  savePending();
}

// The script loaded the player from the file, which already has every op.
function clearPending(id) {
  if (pending[String(id)]) {
    delete pending[String(id)];
    savePending();
  }
}

// Runs fn(data) on a linked Discord user's data and saves it, whether or not
// they are in the Roblox server. Returns { error } if they aren't linked.
function edit(discordId, fn) {
  const roblox = robloxOf(discordId);
  if (!roblox) return { error: 'You have not linked a Roblox account yet. Use `/link`.' };
  return editRoblox(roblox, fn);
}

// Same, by Roblox id (used for the other player in /give).
function editRoblox(roblox, fn, opts) {
  const data = readPlayer(roblox) || { Version: 1 };
  if (data.Balance === undefined) data.Balance = STARTING_BALANCE;
  if (isProfile(roblox) && links.names[String(roblox)]) data.Name = links.names[String(roblox)];
  if (!data.Name && links.names[String(roblox)]) data.Name = links.names[String(roblox)];
  const before = snapshot(data);
  const result = fn(data);
  writePlayer(roblox, data);
  if (isLocked(roblox)) enqueue(roblox, deriveOps(before, data, opts));
  return { data, result };
}

function view(discordId) {
  const roblox = robloxOf(discordId);
  if (!roblox) return { error: 'You have not linked a Roblox account yet. Use `/link`.' };
  const data = readPlayer(roblox) || { Version: 1 };
  if (data.Balance === undefined) data.Balance = STARTING_BALANCE;
  return { data, roblox };
}

module.exports = {
  STARTING_BALANCE,
  PLAYERS_DIR,
  lock,
  unlock,
  isLocked,
  readPlayer,
  writePlayer,
  allPlayerIds,
  ownerOf,
  createCode,
  redeemCode,
  unlinkDiscord,
  robloxOf,
  linkedOf,
  isProfile,
  setProfileName,
  discordOf,
  nameOf,
  edit,
  editRoblox,
  view,
  pendingFor,
  mergePending,
  clearPending,
  addItems,
  setCapProvider,
  setMultiCapProvider,
  setItemHooks,
  capFor,
  multiCapFor,
};
