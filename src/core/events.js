'use strict';
// The script's events, for the bot's own games: the weekend multiplier and the
// random luck and XP boosts.
//  - While the script is online (it polls the bot) its live state is used, so
//    both sides always agree (host.js keeps a copy sent with every poll).
//  - While it is offline the bot works the weekend out from the same settings
//    (exported to botdata.json) and the same calendar, and runs its own random
//    luck and XP boosts on the same schedule rules. Like the script's, those
//    boosts live in memory only. They show on
//    the #events board.

const crypto = require('crypto');
const game = require('./gamedata');
const host = require('./host');
const mayor = require('./mayor');

const nowSeconds = () => Math.floor(Date.now() / 1000);
const random = () => crypto.randomInt(0, 2 ** 40) / 2 ** 40;
const between = (low, high) => {
  low = Math.max(1, Math.floor(low));
  high = Math.max(low, Math.floor(high));
  return low + Math.floor(random() * (high - low + 1));
};

const live = () => {
  const events = host.scriptOnline() ? host.current().events : null;
  return events || null;
};

// Weekend -----------------------------------------------------------------------
function ownWeekend() {
  const loaded = game.get();
  const W = loaded && loaded.Weekend;
  if (!W) return { active: false, multiplier: 1, includes: {} };
  const date = new Date();
  let active = false;
  if (W.Mode === 'on') active = true;
  else if (W.Mode !== 'off') active = W.Days[String(date.getDay() + 1)] === true; // Lua: 1 = Sunday
  const top = W.MaxMultiplier || 5;
  let multiplier;
  if (typeof W.Multiplier === 'number') {
    multiplier = Math.min(Math.max(W.Multiplier, 1), top);
  } else {
    const seed = Number(`${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`);
    const tiers = (W.Chances || []).filter((c) => c.Weight > 0).sort((a, b) => a.Tier - b.Tier);
    const total = tiers.reduce((sum, c) => sum + c.Weight, 0);
    multiplier = 2;
    if (total > 0) {
      let state = (seed * 69069 + 1) % 4294967296;
      state = (state * 69069 + 1) % 4294967296;
      let pick = (state / 4294967296) * total;
      for (const entry of tiers) {
        pick -= entry.Weight;
        multiplier = entry.Tier;
        if (pick < 0) break;
      }
    }
    multiplier = Math.min(Math.max(multiplier, 1), top);
  }
  return { active, multiplier, includes: W.Includes || {} };
}

function weekend() {
  const own = ownWeekend();
  const events = live();
  if (events && events.weekend) return { active: events.weekend.active === true, multiplier: Number(events.weekend.multiplier) || 1, includes: own.includes };
  return own;
}

// The amount after the weekend multiplier and the mayor's perks. They stack: a
// weekend x3 and a mayor's +20% make x3.6. kind: Games, Bets, Daily, Sales, Refunds, Work, Tasks.
function weekendBoost(amount, kind) {
  if (amount <= 0) return amount;
  const w = weekend();
  const event = w.includes[kind] === false || !w.active ? 1 : w.multiplier;
  const multiplier = event * mayor.coinMult(kind);
  return multiplier === 1 ? amount : Math.floor(amount * multiplier + 0.5);
}

const WORDS = { 2: 'doubled', 3: 'tripled', 4: 'quadrupled', 5: 'quintupled' };
function weekendTag() {
  const w = weekend();
  if (!w.active) return '';
  return ` 🎉 Weekend ${WORDS[w.multiplier] || `x${w.multiplier}`}`;
}

// Boost events ---------------------------------------------------------------------
const state = {
  luck: { value: 0, endsAt: 0, nextAt: 0 },
  xp: { value: 1, endsAt: 0, nextAt: 0 },
};
let announcer = null;
const say = (text) => {
  if (announcer) announcer(text);
};

function pickWeighted(list, fallback) {
  const total = list.reduce((sum, entry) => sum + entry[1], 0);
  if (total <= 0) return fallback;
  let pick = random() * total;
  for (const entry of list) {
    pick -= entry[1];
    if (pick < 0) return entry[0];
  }
  return list[list.length - 1][0];
}

function tick() {
  const loaded = game.get();
  const B = loaded && loaded.Boosts;
  if (!B || host.scriptOnline()) return;
  const now = nowSeconds();
  const schedule = (settings, s) => {
    s.nextAt = now + between(settings.MinGap, settings.MaxGap) * 60;
  };
  const check = (settings, s, begin, endText) => {
    if (!B.Enabled || !settings.Enabled) {
      s.endsAt = 0;
      return;
    }
    if (s.endsAt > 0) {
      if (now >= s.endsAt) {
        s.endsAt = 0;
        say(endText);
        schedule(settings, s);
      }
      return;
    }
    if (s.nextAt === 0) schedule(settings, s);
    else if (now >= s.nextAt) begin();
  };
  check(
    B.Luck,
    state.luck,
    () => {
      const level = pickWeighted(B.Luck.Levels, 1);
      const minutes = between(B.Luck.MinMinutes, B.Luck.MaxMinutes);
      state.luck.value = level;
      state.luck.endsAt = now + minutes * 60;
      say(`🍀 **LUCK BOOST!** Everyone gets +${level} lucky roll${level === 1 ? '' : 's'} on cases, capsules and job promotions for ${minutes} minutes (bets are not affected). Go go go!`);
    },
    '🍀 The luck boost is over. Another one will come along at some point!',
  );
  check(
    B.Xp,
    state.xp,
    () => {
      const multiplier = pickWeighted(B.Xp.Multipliers, 2);
      const minutes = between(B.Xp.MinMinutes, B.Xp.MaxMinutes);
      state.xp.value = multiplier;
      state.xp.endsAt = now + minutes * 60;
      say(`✨ **XP BOOST!** ${multiplier}x crime and hunter XP, and every \`/work\` shift counts ${multiplier}x toward a promotion, for ${minutes} minutes. Level up!`);
    },
    '✨ The XP boost is over. Another one will come along at some point!',
  );
}

setInterval(() => {
  try {
    tick();
  } catch (error) {
    console.error('Event tick failed:', error);
  }
}, 5000).unref();

// Extra rolls everyone has right now (never used on bets).
function luckLevel() {
  const events = live();
  let level;
  if (events && events.luck) level = events.luck.endsAt > nowSeconds() ? Number(events.luck.value) || 0 : 0;
  else level = state.luck.endsAt > nowSeconds() ? state.luck.value : 0;
  return level + mayor.luckBonus();
}

// XP multiplier right now (1 when no XP boost is running).
function xpMultiplier() {
  const events = live();
  let value;
  if (events && events.xp) value = events.xp.endsAt > nowSeconds() ? Number(events.xp.value) || 1 : 1;
  else value = state.xp.endsAt > nowSeconds() ? state.xp.value : 1;
  return value * mayor.xpMult();
}

// Shifts one /work counts for toward a promotion (1.5x gives 1 or 2).
function shiftCredit() {
  const multiplier = xpMultiplier();
  let whole = Math.floor(multiplier);
  if (random() < multiplier - whole) whole += 1;
  return Math.max(1, whole);
}

// A luck boost bought with the public fund (script offline). False if one can't start.
function startLuck(level, minutes) {
  const now = nowSeconds();
  const B = (game.get() || {}).Boosts;
  if (!B || !B.Enabled || !B.Luck.Enabled || state.luck.endsAt > now) return false;
  state.luck.value = level;
  state.luck.endsAt = now + minutes * 60;
  say(`🍀 Luck boost +${level} for ${minutes} minutes.`);
  return true;
}

// What is running right now, for /event: { luck, xp } are null or { value, left (seconds) }.
function status() {
  const now = nowSeconds();
  const events = live();
  const one = (kind) => {
    const source = events && events[kind] ? events[kind] : state[kind];
    return source && source.endsAt > now ? { value: Number(source.value) || 0, left: source.endsAt - now, endsAt: source.endsAt } : null;
  };
  return { luck: one('luck'), xp: one('xp'), weekend: weekendTag() };
}

module.exports = { startLuck, announce: say, weekendBoost, weekendTag, luckLevel, xpMultiplier, shiftCredit, status, setAnnouncer: (fn) => { announcer = fn; } };
