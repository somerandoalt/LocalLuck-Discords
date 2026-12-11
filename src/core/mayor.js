'use strict';
// Mayors and elections, a bit like Hypixel SkyBlock. A mayor serves for a term
// (MAYOR_TERM_HOURS in .env, default 96). While a term runs, three candidates for
// the NEXT term are up for election and players vote with /mayor vote. When the
// term ends the most voted candidate takes over (a tie or no votes is decided
// randomly among the leaders). Each mayor changes the game with small perks and
// usually a downside: coin boosts on some kinds of winnings, an XP boost, extra
// luck, or a different tax rate on the rich.
//
// The perks are deliberately smaller than the random events and they STACK with
// them: a weekend x3 and a mayor's +20% make x3.6. The bot owns the election.
// While the Roblox script is online it gets the current mayor with every poll
// (see api.js) and applies the same perks there.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(__dirname, '..', '..', 'data', 'mayor.json');
const TERM_SECONDS = Math.max(1, Number(process.env.MAYOR_TERM_HOURS) || 96) * 3600;
const CANDIDATES = 3;

// coin: multipliers on winnings by kind (All applies to every kind). Kinds are the
// ones the weekend event uses: Games, Bets, Daily, Sales, Refunds, Work, Tasks.
// tax: multiplier on the tax bill rate. luck: extra lucky rolls. xp: XP multiplier.
const MAYORS = {
  aria: {
    ups: ['Selling items pays +20%', 'Refunds pay +10%'],
    downs: ['Tax bills are 15% higher'],
    name: 'Aria the Merchant', emoji: '🛍️', slogan: 'Buy low, sell high!',
    perks: ['Selling items pays +20%', 'Refunds +10%', 'Downside: tax bills +15%'],
    coin: { Sales: 1.2, Refunds: 1.1 }, tax: 1.15,
  },
  diaz: {
    ups: ['Games and bets pay +10%'],
    downs: ['Selling items pays 5% less'],
    name: 'Diaz the Gambler', emoji: '🎲', slogan: 'Fortune favours the bold!',
    perks: ['Games and bets pay +10%', 'Downside: selling items pays -5%'],
    coin: { Games: 1.1, Bets: 1.1, Sales: 0.95 },
  },
  finn: {
    ups: ['1.25x XP (crime, hunter, job promotions)', 'Tasks pay +10%'],
    downs: ['No coin bonus on games, bets, work or selling'],
    name: 'Finnegan the Scholar', emoji: '📚', slogan: 'Knowledge is power!',
    perks: ['XP boost x1.25 (crime, hunter, job promotions)', 'Tasks pay +10%'],
    xp: 1.25, coin: { Tasks: 1.1 },
  },
  marina: {
    ups: ['Tax bills are halved', 'Daily reward +20%'],
    downs: ['No bonus on games, work, selling or XP'],
    name: 'Marina the Fair', emoji: '⚖️', slogan: 'Everyone pays their share, but not more!',
    perks: ['Tax bills halved', 'Daily reward +20%'],
    tax: 0.5, coin: { Daily: 1.2 },
  },
  bruno: {
    ups: ['Work, tasks and daily pay +15%'],
    downs: ['Tax bills are doubled (hits the rich hardest)', 'No bonus on games or selling'],
    name: 'Bruno the Populist', emoji: '✊', slogan: 'Tax the rich, pay the workers!',
    perks: ['Tax bills doubled (the rich pay more)', 'Work, tasks and daily pay +15%'],
    tax: 2, coin: { Work: 1.15, Tasks: 1.15, Daily: 1.15 },
  },
  luna: {
    ups: ['+1 lucky roll on cases, capsules, pulls and packages'],
    downs: ['Selling items pays 5% less'],
    name: 'Lucky Luna', emoji: '🍀', slogan: 'Today is your lucky day!',
    perks: ['+1 lucky roll on cases, capsules, pulls and packages', 'Downside: selling items pays -5%'],
    luck: 1, coin: { Sales: 0.95 },
  },
  sterling: {
    ups: ['All winnings +8%'],
    downs: ['Tax bills are 25% higher', 'XP is 5% lower'],
    name: 'Sterling the Banker', emoji: '🏦', slogan: 'A rising tide lifts all coins!',
    perks: ['All winnings +8%', 'Tax bills +25%', 'Downside: XP -5%'],
    coin: { All: 1.08 }, tax: 1.25, xp: 0.95,
  },
  rex: {
    ups: ['1.15x XP', 'Work pays +10%'],
    downs: ['Tax bills are 10% higher'],
    name: 'Rex the Enforcer', emoji: '🚔', slogan: 'Law and order!',
    perks: ['XP boost x1.15', 'Work pays +10%', 'Tax bills +10%'],
    xp: 1.15, coin: { Work: 1.1 }, tax: 1.1,
  },
};
const KEYS = Object.keys(MAYORS);

const now = () => Math.floor(Date.now() / 1000);
const pick = (list) => list[crypto.randomInt(0, list.length)];
let announcer = null;
let state = null;

function load() {
  try {
    if (fs.existsSync(FILE)) state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (error) {
    console.warn('mayor.json is damaged, starting a new term');
  }
  if (!state || typeof state !== 'object') state = null;
}

function save() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch (error) {
    // not fatal
  }
}

const draw = (exclude) => {
  const pool = KEYS.filter((key) => key !== exclude);
  const chosen = [];
  while (chosen.length < Math.min(CANDIDATES, pool.length)) {
    const key = pick(pool);
    if (!chosen.includes(key)) chosen.push(key);
  }
  return chosen;
};

function tally() {
  const counts = {};
  for (const key of state.election.candidates) counts[key] = 0;
  for (const key of Object.values(state.election.votes)) if (key in counts) counts[key] += 1;
  return counts;
}

// Starts a term and an election for the next one.
function begin(key, previous) {
  const start = now();
  state = {
    term: { mayor: key, startedAt: start, endsAt: start + TERM_SECONDS },
    election: { candidates: draw(key), votes: {} },
    history: [...((previous && previous.history) || [])].slice(-9),
  };
}

// Ends terms that are over. Safe to call as often as you like.
function maintain() {
  if (!state) load();
  if (!state) {
    begin(pick(KEYS), null);
    save();
    return;
  }
  let moved = false;
  while (now() >= state.term.endsAt) {
    const counts = tally();
    const top = Math.max(...Object.values(counts));
    const winner = pick(Object.keys(counts).filter((key) => counts[key] === top));
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const old = state;
    // The next term starts when the last one ended, so a bot that was offline catches up.
    const startedAt = old.term.endsAt;
    begin(winner, { history: [...old.history, { mayor: old.term.mayor, startedAt: old.term.startedAt, endedAt: startedAt }] });
    state.term.startedAt = startedAt;
    state.term.endsAt = startedAt + TERM_SECONDS;
    moved = true;
    if (announcer && now() < state.term.endsAt) {
      const m = MAYORS[winner];
      announcer(`🗳️ **${m.emoji} ${m.name} is the new mayor!** (${counts[winner]} of ${total} vote${total === 1 ? '' : 's'}) ${m.perks.join(' | ')}\nVote for the next mayor with \`/mayor vote\`.`);
    }
  }
  if (moved) save();
}

setInterval(() => {
  try {
    maintain();
  } catch (error) {
    console.error('Mayor tick failed:', error);
  }
}, 60000).unref();

function mayor() {
  maintain();
  return { key: state.term.mayor, def: MAYORS[state.term.mayor], endsAt: state.term.endsAt, startedAt: state.term.startedAt };
}

const effectOf = () => mayor().def;
const coinMult = (kind) => {
  const coin = effectOf().coin || {};
  return (coin.All || 1) * (coin[kind] || 1);
};
const xpMult = () => effectOf().xp || 1;
const luckBonus = () => effectOf().luck || 0;
const taxMult = () => effectOf().tax || 1;

function election() {
  maintain();
  return { candidates: state.election.candidates, counts: tally(), votes: { ...state.election.votes }, endsAt: state.term.endsAt };
}

// -> { ok, changed } or { error }
function vote(discordId, key) {
  maintain();
  if (!state.election.candidates.includes(key)) return { error: 'That mayor is not running.' };
  const changed = state.election.votes[discordId] !== undefined && state.election.votes[discordId] !== key;
  state.election.votes[discordId] = key;
  save();
  return { ok: true, changed };
}

// Takes back a vote (a removed reaction). -> true if it counted.
function unvote(discordId, key) {
  maintain();
  if (state.election.votes[discordId] !== key) return false;
  delete state.election.votes[discordId];
  save();
  return true;
}

const history = () => {
  maintain();
  return state.history.slice().reverse();
};

// What the Roblox script needs, sent with every poll.
function summary() {
  const current = mayor();
  const m = current.def;
  return { key: current.key, name: m.name, emoji: m.emoji, endsAt: current.endsAt, perks: m.perks, coin: m.coin || {}, xp: m.xp || 1, luck: m.luck || 0, tax: m.tax || 1 };
}

// Host tool: put a mayor in office right now (the election carries on).
function setMayor(key) {
  maintain();
  if (!MAYORS[key]) return false;
  state.term.mayor = key;
  save();
  return true;
}

maintain();

module.exports = { MAYORS, KEYS, mayor, coinMult, xpMult, luckBonus, taxMult, election, vote, unvote, history, summary, setMayor, setAnnouncer: (fn) => { announcer = fn; } };
