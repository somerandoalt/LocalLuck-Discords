'use strict';
// Server-only events and their budget. Every server has a small record in
// data/server-events.json (about 300 bytes; 1,000 servers is roughly 0.3 MB):
//   b      budget left (points; for a coin rain 1 point = 1 coin)
//   t      when the budget was last topped up
//   luck   { level, endsAt }   a running server luck boost
//   rains  { id: {...} }       coin rains that are still open
//   caught { d, u }            what each person caught today (UTC), capped per person
//   hist   the last few events      ann  when the last announcement was sent
// A server's budget grows with how many of its players were active in the last
// 24 hours, up to a cap, so the coins a server can create stay small. Limits can
// be changed in .env (SERVER_BUDGET_*).

const fs = require('fs');
const path = require('path');
const servers = require('./servers');

const FILE = path.join(__dirname, '..', '..', 'data', 'server-events.json');
const DAY = 86400000;
const num = (name, fallback) => (Number.isFinite(Number(process.env[name])) && process.env[name] !== '' && process.env[name] !== undefined ? Number(process.env[name]) : fallback);

const LIMITS = {
  base: num('SERVER_BUDGET_BASE', 5000), // every server, per day
  perActive: num('SERVER_BUDGET_PER_ACTIVE', 250), // per player active in the last 24h
  maxDaily: num('SERVER_BUDGET_MAX_DAILY', 100000), // no matter how big the server is
  storeDays: num('SERVER_BUDGET_STORE_DAYS', 3), // unused budget is kept up to this many days
  maxPerCatch: num('SERVER_RAIN_MAX_PER_CATCH', 2500),
  maxPerPersonDay: num('SERVER_RAIN_MAX_PER_PERSON_DAY', 5000),
  minAgeMs: num('SERVER_RAIN_MIN_AGE_MINUTES', 30) * 60000, // time since someone first used the bot there
  luckCost: num('SERVER_LUCK_COST', 4000), // per luck level per hour
  maxLuck: 3,
  maxLuckHours: 6,
  announceGapMs: 10 * 60000,
};

let state = {};
try {
  if (fs.existsSync(FILE)) state = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
} catch (error) {
  console.warn('server-events.json is damaged, server budgets start over');
}

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch (error) {
    console.warn('Could not save server-events.json:', error.message);
  }
}

// What a server earns per day right now.
function dailyOf(guildId, now = Date.now()) {
  const active = servers.activeCount(guildId, now - DAY);
  return { active, daily: Math.min(LIMITS.maxDaily, LIMITS.base + active * LIMITS.perActive) };
}

// The server's record, with its budget topped up for the time that has passed.
function recordOf(guildId, now = Date.now()) {
  let record = state[guildId];
  const { daily } = dailyOf(guildId, now);
  const cap = daily * LIMITS.storeDays;
  if (!record) {
    // A server starts with one day's budget.
    record = state[guildId] = { b: daily, t: now, rains: {}, hist: [] };
  } else if (now > record.t) {
    // Earning stops at the cap, but budget an owner added above it is kept.
    const gained = Math.floor(((now - record.t) / DAY) * daily);
    record.b = Math.max(record.b, Math.min(cap, Math.max(record.b, 0) + gained));
    record.t = now;
  }
  return record;
}

const budgetOf = (guildId) => {
  const record = recordOf(guildId);
  return { budget: Math.floor(record.b), ...dailyOf(guildId), cap: dailyOf(guildId).daily * LIMITS.storeDays };
};

// -> true when the budget covered it.
function spend(guildId, amount) {
  const record = recordOf(guildId);
  if (amount > record.b) return false;
  record.b -= amount;
  save();
  return true;
}

function refund(guildId, amount) {
  if (amount <= 0) return;
  const record = recordOf(guildId);
  record.b += amount;
  save();
}

// Bot owners only: adds budget, which may go above the usual cap.
function topup(guildId, amount) {
  const record = recordOf(guildId);
  record.b += amount;
  save();
  return Math.floor(record.b);
}

function log(guildId, text, by) {
  const record = recordOf(guildId);
  record.hist = [{ text: String(text).slice(0, 120), by, at: Date.now() }, ...(record.hist || [])].slice(0, 10);
  save();
}

const historyOf = (guildId) => (state[guildId] && state[guildId].hist) || [];

// Luck ------------------------------------------------------------------------

// The luck level running for this server, 0 when none. Read by case, capsule and pull commands.
function luckFor(guildId) {
  const record = guildId && state[guildId];
  if (!record || !record.luck) return 0;
  if (record.luck.endsAt <= Date.now()) {
    delete record.luck;
    save();
    return 0;
  }
  return record.luck.level;
}

const luckInfo = (guildId) => (luckFor(guildId) ? state[guildId].luck : null);

function startLuck(guildId, level, hours) {
  const record = recordOf(guildId);
  record.luck = { level, endsAt: Date.now() + hours * 3600000 };
  save();
}

// Rains -----------------------------------------------------------------------

const rainsOf = (guildId) => recordOf(guildId).rains;
const allRains = () => Object.entries(state).flatMap(([guildId, record]) => Object.values(record.rains || {}).map((rain) => ({ guildId, rain })));

function saveRains() {
  save();
}

// What this person has already caught today and how much more they may.
function caughtLeft(guildId, userId) {
  const record = recordOf(guildId);
  const day = new Date().toISOString().slice(0, 10);
  if (!record.caught || record.caught.d !== day) record.caught = { d: day, u: {} };
  return Math.max(0, LIMITS.maxPerPersonDay - (record.caught.u[userId] || 0));
}

function addCaught(guildId, userId, amount) {
  const record = recordOf(guildId);
  caughtLeft(guildId, userId);
  record.caught.u[userId] = (record.caught.u[userId] || 0) + amount;
  save();
}

function announced(guildId) {
  const record = recordOf(guildId);
  const wait = (record.ann || 0) + LIMITS.announceGapMs - Date.now();
  if (wait > 0) return Math.ceil(wait / 1000);
  record.ann = Date.now();
  save();
  return 0;
}

module.exports = { LIMITS, budgetOf, spend, refund, topup, log, historyOf, luckFor, luckInfo, startLuck, rainsOf, allRains, saveRains, caughtLeft, addCaught, announced };
