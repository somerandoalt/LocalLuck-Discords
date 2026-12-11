'use strict';
// The bot's side of the host panel. Two things live here:
//   1. A command queue. Admins queue host commands (the script's !setjackpot,
//      !favor, !weekendmult...). The script picks them up on its next poll, runs
//      them, and sends back what they said.
//   2. The rigging snapshot. The script is the one source of truth for luck,
//      bypass and forced rolls; it sends a copy with its polls. The bot uses it
//      in its own games (coin flip, dice, wheel, cases, sticker capsules).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, '..', '..', 'data', 'rig.json');
const WAIT_MS = 20000;

const ADMIN_IDS = new Set(
  String(process.env.ADMIN_IDS || '')
    .split(/[\s,]+/)
    .filter(Boolean),
);

// Admins added with /botadmin. Only the owners (ADMIN_IDS in .env) change them.
const ADMIN_FILE = path.join(__dirname, '..', '..', 'data', 'admins.json');
let added = [];
try {
  if (fs.existsSync(ADMIN_FILE)) added = JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8')) || [];
} catch (error) {
  console.warn('admins.json is damaged, only ADMIN_IDS are admins');
}

const isOwner = (discordId) => ADMIN_IDS.has(String(discordId));
const isAdmin = (discordId) => isOwner(discordId) || added.includes(String(discordId));

// -> true if something changed.
function setAdmin(discordId, on) {
  const id = String(discordId);
  if (added.includes(id) === on) return false;
  added = on ? [...added, id] : added.filter((entry) => entry !== id);
  fs.mkdirSync(path.dirname(ADMIN_FILE), { recursive: true });
  fs.writeFileSync(ADMIN_FILE, JSON.stringify(added));
  return true;
}

const adminList = () => ({ owners: [...ADMIN_IDS], added: [...added] });

// Rigging ----------------------------------------------------------------------

let rig = { favor: {}, admins: {}, bypass: {}, force: {}, maxLuck: 100 };
let consumeOpen = 0; // consume commands the script has not confirmed yet

try {
  if (fs.existsSync(FILE)) rig = { ...rig, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (error) {
  console.warn('rig.json is damaged, starting without rigging');
}

function saveRig() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(rig));
  } catch (error) {
    // not fatal
  }
}

// Players who can't be robbed by other players (set with /admin protect). Kept in
// its own file because the rig file is replaced by every poll from the script.
const NOROB_FILE = path.join(path.dirname(FILE), 'norob.json');
let noRob = {};

try {
  if (fs.existsSync(NOROB_FILE)) noRob = JSON.parse(fs.readFileSync(NOROB_FILE, 'utf8')) || {};
} catch (error) {
  console.warn('norob.json is damaged, nobody is protected');
}

const robProtected = (robloxId) => noRob[String(robloxId)] === true;

function setRobProtected(robloxId, on) {
  if (on) noRob[String(robloxId)] = true;
  else delete noRob[String(robloxId)];
  try {
    fs.mkdirSync(path.dirname(NOROB_FILE), { recursive: true });
    fs.writeFileSync(NOROB_FILE, JSON.stringify(noRob));
  } catch (error) {
    // not fatal
  }
}

const robProtectedList = () => Object.keys(noRob);

function setRig(snapshot) {
  const next = {
    favor: snapshot.favor || {},
    admins: snapshot.admins || {},
    hosts: snapshot.hosts || {},
    bypass: snapshot.bypass || {},
    force: consumeOpen > 0 ? rig.force : snapshot.force || {},
    maxLuck: Number(snapshot.maxLuck) || 100,
    events: snapshot.events || null,
  };
  rig = next;
  saveRig();
}

function current() {
  return rig;
}

// Extra rolls this player gets (admins always have max luck).
function luckOf(robloxId) {
  const id = String(robloxId);
  let level = Number(rig.favor[id]) || 0;
  if (rig.admins[id]) level = Math.max(level, rig.maxLuck);
  return Math.max(0, Math.floor(level));
}

function bypassOf(robloxId) {
  return rig.bypass[String(robloxId)] || {};
}

function forcedFor(robloxId, kind) {
  const entry = rig.force[String(robloxId)];
  return entry && entry[kind] ? entry[kind] : null;
}

// Counts one use of a forced roll, here at once and in the script on its next poll.
function useForce(robloxId, kind) {
  const id = String(robloxId);
  const entry = rig.force[id];
  const forced = entry && entry[kind];
  if (!forced) return;
  if (forced.Left > 0) {
    forced.Left -= 1;
    if (forced.Left <= 0) {
      delete entry[kind];
      if (Object.keys(entry).length === 0) delete rig.force[id];
    }
  }
  saveRig();
  consumeOpen += 1;
  enqueue('__consume', [id, kind]).finally(() => {
    consumeOpen = Math.max(0, consumeOpen - 1);
  });
}

// Best of (1 + level) rolls, same as the script's luckyRoll: the first roll wins ties.
function luckyRoll(level, rollFn, scoreFn) {
  let best = rollFn();
  if (best === null || best === undefined) return best;
  let bestScore = scoreFn(best);
  for (let i = 0; i < level; i += 1) {
    const candidate = rollFn();
    if (candidate === null || candidate === undefined) continue;
    const score = scoreFn(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

// Command queue ----------------------------------------------------------------

const queue = []; // { id, name, args, sent, resolve, timer }
let lastSeen = 0;

function seen() {
  lastSeen = Date.now();
}

function scriptOnline() {
  return Date.now() - lastSeen < 15000;
}

// Queues a host command. Resolves with { ok, lines } or { ok: false, error }.
function enqueue(name, args) {
  return new Promise((resolve) => {
    const entry = { id: crypto.randomBytes(6).toString('hex'), name, args: args.map(String), sent: false, resolve };
    entry.timer = setTimeout(() => {
      const index = queue.indexOf(entry);
      if (index >= 0) queue.splice(index, 1);
      resolve({ ok: false, error: 'The Roblox script did not answer in time. Is it running with `Config.Sync.Enabled = true`?' });
    }, WAIT_MS);
    queue.push(entry);
  });
}

// Commands the script has not been given yet.
function take() {
  const fresh = queue.filter((entry) => !entry.sent);
  for (const entry of fresh) entry.sent = true;
  return fresh.map((entry) => ({ id: entry.id, name: entry.name, args: entry.args }));
}

function complete(results) {
  for (const result of results) {
    const index = queue.findIndex((entry) => entry.id === result.id);
    if (index < 0) continue;
    const [entry] = queue.splice(index, 1);
    clearTimeout(entry.timer);
    entry.resolve({ ok: result.ok !== false, lines: Array.isArray(result.lines) ? result.lines : [], error: result.error });
  }
}

module.exports = { isOwner, setAdmin, adminList, robProtected, setRobProtected, robProtectedList, isAdmin, setRig, current, luckOf, bypassOf, forcedFor, useForce, luckyRoll, enqueue, take, complete, seen, scriptOnline };
