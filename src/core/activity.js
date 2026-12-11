'use strict';
// Who has been playing, for taxes. Every command or button a linked player uses
// is counted here (data/activity.json). The Roblox script gets the list with its
// sync poll and counts it too, so Discord players and Roblox players are treated
// the same. Same rules as Economy/Taxes.lua.

const fs = require('fs');
const path = require('path');
const game = require('./gamedata');

const FILE = path.join(__dirname, '..', '..', 'data', 'activity.json');
let records = {}; // robloxId -> { Last, Total, Score }
try {
  if (fs.existsSync(FILE)) records = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
} catch (error) {
  console.warn('activity.json is damaged, starting again');
}

const now = () => Math.floor(Date.now() / 1000);

function rules() {
  const loaded = game.get();
  return { MinActions: 3, IdleHours: 24, HoursPerVisit: 2, MaxIdleHours: 168, ...((loaded && loaded.Tax) || {}) };
}

// Played enough, and recently enough. Regular players stay billable longer.
function isActive(record, time = now()) {
  const R = rules();
  const hours = Math.min(R.IdleHours + (record.Score || 0) * R.HoursPerVisit, R.MaxIdleHours);
  return (record.Actions || record.Total || 0) >= R.MinActions && time - (record.Active || record.Last || 0) <= hours * 3600;
}

function touch(robloxId) {
  const id = String(robloxId);
  const time = now();
  const record = records[id] || { Last: 0, Total: 0, Score: 0 };
  if (record.Total >= rules().MinActions && !isActive(record, time)) record.Score = 0;
  // A "visit" is counted at most every ten minutes.
  if (record.Score === 0 || time - record.Last >= 600) record.Score += 1;
  record.Total += 1;
  record.Last = time;
  records[id] = record;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(records));
  } catch (error) {
    // not fatal
  }
}

// Players seen lately, for the script's poll.
function recent() {
  const since = now() - 8 * 86400;
  return Object.fromEntries(Object.entries(records).filter(([, record]) => record.Last >= since));
}

module.exports = { touch, recent, isActive, of: (robloxId) => records[String(robloxId)] || null };
