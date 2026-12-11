'use strict';
// Slash commands. They read and write the same player data as the Roblox
// script (see store.js), so coins and items are shared.

const crypto = require('crypto');
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const store = require('./core/store');
const host = require('./core/host');
const events = require('./core/events');
const pairs = require('./items/pairs');
const servers = require('./core/servers');
const staff = require('./core/staff');

const MIN_BET = 1;
const MAX_BET = 25000;
const DAILY_AMOUNT = 300;
const DAILY_COOLDOWN = 24 * 60 * 60; // seconds
const COOLDOWNS = { flip: 3, dice: 3, wheel: 4, give: 3, sell: 2, case: 4, sticker: 4 }; // seconds, per user
const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

const lastUse = new Map();

function onCooldown(userId, key) {
  const id = `${userId}:${key}`;
  const now = Date.now();
  const last = lastUse.get(id) || 0;
  const wait = (COOLDOWNS[key] || 3) * 1000 - (now - last);
  if (wait > 0) return Math.ceil(wait / 1000);
  lastUse.set(id, now);
  return 0;
}

function num(value) {
  return Math.round(value).toLocaleString('en-US');
}

function duration(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

// 100, 1k, 2.5k, 1m, all, half -> whole number or null
function parseAmount(text, balance) {
  const t = String(text || '').trim().toLowerCase();
  if (t === 'all' || t === 'allin' || t === 'max') return balance;
  if (t === 'half') return Math.floor(balance / 2);
  const match = t.match(/^(\d+\.?\d*)([km]?)$/);
  if (!match) return null;
  let value = parseFloat(match[1]);
  if (match[2] === 'k') value *= 1000;
  if (match[2] === 'm') value *= 1000000;
  return Math.floor(value);
}

function checkBet(text, balance, noLimit) {
  const raw = parseAmount(text, balance);
  if (raw === null) return { error: 'Use a number like `100`, `1k`, `half` or `all`.' };
  const shortcut = ['all', 'allin', 'max', 'half'].includes(String(text).trim().toLowerCase());
  const bet = shortcut && !noLimit ? Math.min(raw, MAX_BET) : raw;
  if (bet < MIN_BET) return { error: `The minimum bet is ${num(MIN_BET)} coins.` };
  if (!noLimit && bet > MAX_BET) return { error: `The maximum bet is ${num(MAX_BET)} coins.` };
  if (bet > balance) return { error: `You only have ${num(balance)} coins.` };
  return { bet };
}

function netWorth(data) {
  const items = (data.Items || []).reduce((sum, item) => sum + (Number(item.Value) || 0), 0);
  const bank = data.Bank ? (Number(data.Bank.Savings) || 0) - (Number(data.Bank.Debt) || 0) : 0;
  return (data.Balance || 0) + bank + items;
}

function itemLabel(item) {
  const prefix = `${item.StatTrak ? 'StatTrak™ ' : ''}${item.Souvenir ? 'Souvenir ' : ''}`;
  const wear = item.WearAbbr && item.WearAbbr !== 'N/A' ? ` (${item.WearAbbr})` : '';
  const named = item.CustomName ? `"${item.CustomName}" (${prefix}${item.Name}${wear})` : `${prefix}${item.Name}${wear}`;
  return `${item.Emoji || '📦'} ${named}`;
}

function fail(interaction, text) {
  return interaction.reply({ content: `❌ ${text}`, flags: MessageFlags.Ephemeral });
}

const commands = [];

function add(builder, run) {
  const entry = { data: builder, run };
  commands.push(entry);
  return entry;
}

// /link -----------------------------------------------------------------------

add(
  new SlashCommandBuilder()
    .setName('link')
    .setDescription('Optional: link your Roblox account to share coins and items with the script'),
  async (interaction) => {
    const existing = store.linkedOf(interaction.user.id);
    const code = store.createCode(interaction.user.id);
    const note = existing ? `\n(You are linked to Roblox ID ${existing}. Finishing this replaces it.)` : '';
    return interaction.reply({
      content:
        `🔗 Your link code is **${code.replace(/-/g, ' ')}** (three words, valid for 10 minutes).\n` +
        'Linking is optional. Once linked you play as your Roblox account; your Discord-only progress is kept and comes back if you `/unlink`.\n' +
        `Join the Roblox server running LocalLuck on the account you want to link and type \`!link ${code.replace(/-/g, ' ')}\` in chat.${note}`,
      flags: MessageFlags.Ephemeral,
    });
  },
);

add(
  new SlashCommandBuilder().setName('unlink').setDescription('Unlink your Roblox account'),
  async (interaction) => {
    const done = store.unlinkDiscord(interaction.user.id);
    return interaction.reply({ content: done ? '🔓 Unlinked. You are back on your Discord profile.' : 'You were not linked.', flags: MessageFlags.Ephemeral });
  },
);

// /bal ------------------------------------------------------------------------

add(
  new SlashCommandBuilder()
    .setName('bal')
    .setDescription('Show coins and net worth')
    .addUserOption((o) => o.setName('user').setDescription('Someone else')),
  async (interaction) => {
    const target = interaction.options.getUser('user') || interaction.user;
    const found = store.view(target.id);
    if (found.error) return fail(interaction, target.id === interaction.user.id ? found.error : 'They have not linked a Roblox account.');
    const { data, roblox } = found;
    const bank = data.Bank
      ? ` | 🏦 Savings ${num(data.Bank.Savings || 0)}${data.Bank.Debt > 0 ? ` | Debt ${num(data.Bank.Debt)}` : ''}`
      : '';
    const inRoblox = store.isLocked(roblox) ? ' (in the Roblox server now)' : '';
    return interaction.reply(
      `💰 **${store.nameOf(roblox)}**${inRoblox}: ${num(data.Balance)} coins | 🎒 ${(data.Items || []).length} items${bank}\n` +
        `📊 Net worth: ${num(netWorth(data))} (wallet + bank + items)`,
    );
  },
);

// /daily ----------------------------------------------------------------------

add(new SlashCommandBuilder().setName('daily').setDescription('Claim your daily bonus'), async (interaction) => {
  const now = Math.floor(Date.now() / 1000);
  const result = store.edit(interaction.user.id, (data) => {
    if (data.DailyClaim && now - data.DailyClaim < DAILY_COOLDOWN) {
      return { wait: DAILY_COOLDOWN - (now - data.DailyClaim) };
    }
    data.DailyClaim = now;
    const amount = events.weekendBoost(DAILY_AMOUNT, 'Daily');
    data.Balance += amount;
    return { ok: true, amount };
  });
  if (result.error) return fail(interaction, result.error);
  if (result.result.wait) return interaction.reply({ content: `🎁 Your daily bonus is ready in ${duration(result.result.wait)}.`, flags: MessageFlags.Ephemeral });
  return interaction.reply(`🎁 Daily bonus claimed: +${num(result.result.amount)} coins${events.weekendTag()} | Balance: ${num(result.data.Balance)}`);
});

// Gambling --------------------------------------------------------------------

function bet(builder, key, play) {
  add(builder, async (interaction) => {
    // Host rigging from the script (luck and bypass), see host.js.
    const roblox = store.robloxOf(interaction.user.id);
    const bypass = roblox ? host.bypassOf(roblox) : {};
    const luck = roblox ? host.luckOf(roblox) : 0;
    const wait = bypass.Cooldowns ? 0 : onCooldown(interaction.user.id, key);
    if (wait) return fail(interaction, `Please wait ${wait}s.`);
    const text = interaction.options.getString('bet');
    const outcome = store.edit(interaction.user.id, (data) => {
      const checked = checkBet(text, data.Balance, bypass.MaxBet);
      if (checked.error) return { error: checked.error };
      return play(interaction, data, checked.bet, luck);
    });
    if (outcome.error) return fail(interaction, outcome.error);
    if (outcome.result.error) return fail(interaction, outcome.result.error);
    return interaction.reply(`${outcome.result.text} | Balance: ${num(outcome.data.Balance)}`);
  });
}

bet(
  new SlashCommandBuilder()
    .setName('flip')
    .setDescription('Coin flip, 50/50')
    .addStringOption((o) =>
      o.setName('side').setDescription('heads or tails').setRequired(true).addChoices({ name: 'heads', value: 'heads' }, { name: 'tails', value: 'tails' }),
    )
    .addStringOption((o) => o.setName('bet').setDescription('100, 1k, half, all').setRequired(true)),
  'flip',
  (interaction, data, amount, luck) => {
    const side = interaction.options.getString('side');
    const result = host.luckyRoll(luck, () => (crypto.randomInt(2) === 0 ? 'heads' : 'tails'), (r) => (r === side ? 1 : 0));
    if (result === side) {
      const won = events.weekendBoost(amount, 'Bets');
      data.Balance += won;
      return { text: `🟡 ${result.toUpperCase()}! You won ${num(won)} coins${events.weekendTag()}` };
    }
    data.Balance -= amount;
    return { text: `💥 ${result.toUpperCase()}! You lost ${num(amount)} coins` };
  },
);

bet(
  new SlashCommandBuilder()
    .setName('dice')
    .setDescription('2d6 against the house, ties push')
    .addStringOption((o) => o.setName('bet').setDescription('100, 1k, half, all').setRequired(true)),
  'dice',
  (interaction, data, amount, luck) => {
    const roll = () => crypto.randomInt(1, 7) + crypto.randomInt(1, 7);
    const mine = host.luckyRoll(luck, roll, (r) => r);
    const house = roll();
    const rolls = `🎲 You rolled ${mine} | House rolled ${house}`;
    if (mine > house) {
      const won = events.weekendBoost(amount, 'Bets');
      data.Balance += won;
      return { text: `${rolls} | ✅ You won ${num(won)}${events.weekendTag()}` };
    }
    if (mine < house) {
      data.Balance -= amount;
      return { text: `${rolls} | 💥 You lost ${num(amount)}` };
    }
    return { text: `${rolls} | 🤝 Tie, bet returned` };
  },
);

bet(
  new SlashCommandBuilder()
    .setName('wheel')
    .setDescription('Roulette, single zero')
    .addStringOption((o) => o.setName('pick').setDescription('red, black, odd, even, green or 0-36').setRequired(true))
    .addStringOption((o) => o.setName('bet').setDescription('100, 1k, half, all').setRequired(true)),
  'wheel',
  (interaction, data, amount, luck) => {
    const pick = interaction.options.getString('pick').trim().toLowerCase();
    let kind;
    let value;
    if (['red', 'black', 'odd', 'even'].includes(pick)) {
      kind = 'outside';
      value = pick;
    } else if (pick === 'green') {
      kind = 'number';
      value = 0;
    } else if (/^\d+$/.test(pick) && Number(pick) <= 36) {
      kind = 'number';
      value = Number(pick);
    } else {
      return { error: 'Pick red, black, odd, even, green or a number from 0 to 36.' };
    }

    const payout = (landed) => {
      if (kind === 'number') return landed === value ? 35 : 0;
      if (landed === 0) return 0;
      if (value === 'red' && RED.has(landed)) return 1;
      if (value === 'black' && !RED.has(landed)) return 1;
      if (value === 'odd' && landed % 2 === 1) return 1;
      if (value === 'even' && landed % 2 === 0) return 1;
      return 0;
    };
    const spin = host.luckyRoll(luck, () => crypto.randomInt(0, 37), payout);
    const multiplier = payout(spin);

    const color = spin === 0 ? '🟢' : RED.has(spin) ? '🔴' : '⚫';
    const landed = `🎡 Landed on ${color} ${spin}`;
    if (multiplier > 0) {
      const won = events.weekendBoost(amount * multiplier, 'Bets');
      data.Balance += won;
      return { text: `${landed} | ✅ You won ${num(won)}${events.weekendTag()}` };
    }
    data.Balance -= amount;
    return { text: `${landed} | 💥 You lost ${num(amount)}` };
  },
);

// /give -----------------------------------------------------------------------

add(
  new SlashCommandBuilder()
    .setName('give')
    .setDescription('Give coins to another linked player')
    .addUserOption((o) => o.setName('user').setDescription('Who gets them').setRequired(true))
    .addStringOption((o) => o.setName('amount').setDescription('100, 1k, half, all').setRequired(true)),
  async (interaction) => {
    const wait = onCooldown(interaction.user.id, 'give');
    if (wait) return fail(interaction, `Please wait ${wait}s.`);

    const target = interaction.options.getUser('user');
    if (target.id === interaction.user.id) return fail(interaction, 'You cannot give coins to yourself.');

    const sender = store.view(interaction.user.id);
    if (sender.error) return fail(interaction, sender.error);
    const receiver = store.view(target.id);
    if (receiver.error) return fail(interaction, 'They have not linked a Roblox account.');
    const amount = parseAmount(interaction.options.getString('amount'), sender.data.Balance);
    if (amount === null || amount < 1) return fail(interaction, 'Use a number like `100`, `1k`, `half` or `all`.');
    if (amount > sender.data.Balance) return fail(interaction, `You only have ${num(sender.data.Balance)} coins.`);

    store.editRoblox(sender.roblox, (data) => {
      data.Balance -= amount;
    });
    store.editRoblox(receiver.roblox, (data) => {
      data.Balance += amount;
    });
    return interaction.reply(`💸 ${interaction.user} gave ${num(amount)} coins to ${target}.`);
  },
);

// /top ------------------------------------------------------------------------

add(
  new SlashCommandBuilder()
    .setName('top')
    .setDescription('Richest players by net worth')
    .addStringOption((o) =>
      o.setName('scope').setDescription('Who to rank (default: everyone)').addChoices({ name: 'everyone (all servers)', value: 'all' }, { name: 'this server only', value: 'server' }),
    ),
  async (interaction) => {
    const local = interaction.options.getString('scope') === 'server';
    if (local && !interaction.guildId) return fail(interaction, 'The server leaderboard only works inside a server.');
    // The server board lists people who have used the bot in this server.
    let ids = store.allPlayerIds();
    let owners = null;
    if (local) {
      owners = new Map();
      for (const discordId of servers.membersOf(interaction.guildId)) {
        const roblox = store.robloxOf(discordId);
        if (roblox) owners.set(String(roblox), discordId);
      }
      ids = [...owners.keys()];
    }
    const rows = [];
    for (const id of ids) {
      if (staff.isStaff(id)) continue;
      const data = store.readPlayer(id);
      if (!data || typeof data.Balance !== 'number') continue;
      rows.push({ id, discordId: owners ? owners.get(String(id)) : null, name: data.Name || store.nameOf(id), worth: netWorth(data) });
    }
    rows.sort((a, b) => b.worth - a.worth);
    const lines = rows.slice(0, 10).map((row, index) => `${index + 1}. ${row.name} — ${num(row.worth)}`);
    const me = rows.findIndex((row) => row.discordId === interaction.user.id);
    const place = local && me >= 10 ? `\nYou: #${me + 1} — ${num(rows[me].worth)}` : '';
    const note = local
      ? `\n*(${rows.length} player${rows.length === 1 ? '' : 's'} who used the bot in this server. Wallet + bank + items.)*`
      : "\n*(wallet + bank + items; stocks and stashes are only counted in the script's !top)*";
    const hidden = staff.isStaff(store.robloxOf(interaction.user.id)) ? '\n*You are staff, so you are not ranked.*' : '';
    return interaction.reply(`🏆 **Top net worth${local ? ` in ${interaction.guild ? interaction.guild.name : 'this server'}` : ''}**\n${lines.join('\n') || 'Nobody yet. Players appear after they use a command here.'}${place}${note}${hidden}`);
  },
);

// /inv and /sell ----------------------------------------------------------------

add(
  new SlashCommandBuilder()
    .setName('inv')
    .setDescription('Show your items')
    .addIntegerOption((o) => o.setName('page').setDescription('Page number').setMinValue(1)),
  async (interaction) => {
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const items = found.data.Items || [];
    if (items.length === 0) return interaction.reply({ content: '🎒 Your inventory is empty.', flags: MessageFlags.Ephemeral });
    const perPage = 12;
    const pages = Math.ceil(items.length / perPage);
    const page = Math.min(interaction.options.getInteger('page') || 1, pages);
    const lines = items
      .slice((page - 1) * perPage, page * perPage)
      .map((item) => `\`${item.Id}\` ${itemLabel(item)} — ${num(item.Value)}${item.Favorite ? ' ⭐' : ''}`);
    return interaction.reply({
      content: `🎒 **Inventory** (page ${page}/${pages}, ${items.length} items)\n${lines.join('\n')}`,
      flags: MessageFlags.Ephemeral,
    });
  },
);

add(
  new SlashCommandBuilder()
    .setName('sell')
    .setDescription('Sell items (cars and shop items are sold in Roblox)')
    .addStringOption((o) => o.setName('item').setDescription('Ids or names, `last`, `pairs`, `souvenir` or `all` (favourites are kept)').setRequired(true)),
  async (interaction) => {
    const wait = onCooldown(interaction.user.id, 'sell');
    if (wait) return fail(interaction, `Please wait ${wait}s.`);
    const which = interaction.options.getString('item').trim().toLowerCase();

    const outcome = store.edit(interaction.user.id, (data) => {
      const items = data.Items || (data.Items = []);
      const loaded = require('./core/gamedata').get();
      const sellable = (item) => item.RarityKey !== 'shop' && !item.Car;
      let matched;
      if (which === 'all') matched = items.filter(sellable);
      else if (which === 'last') {
        const candidates = items.filter(sellable);
        matched = candidates.length ? [candidates[candidates.length - 1]] : [];
      } else if (which === 'souvenir') matched = items.filter((item) => item.Souvenir && sellable(item));
      else if (which === 'pairs' || which === 'pair') {
        const ids = new Set();
        for (const pair of pairs.findPairs(loaded, items.filter(sellable))) {
          ids.add(pair.gun.Id);
          ids.add(pair.glove.Id);
        }
        matched = items.filter((item) => ids.has(item.Id));
      } else {
        const tokens = which.split(/[,\s]+/).filter(Boolean);
        const picked = new Set();
        for (const token of tokens) {
          const id = token.replace(/^#/, '');
          if (/^\d+$/.test(id)) items.filter((item) => String(item.Id) === id && sellable(item)).forEach((item) => picked.add(item));
        }
        // Not ids: a name sells every item that matches it.
        if (picked.size === 0) items.filter((item) => sellable(item) && `${item.CustomName || ''} ${item.Name}`.toLowerCase().includes(which)).forEach((item) => picked.add(item));
        matched = [...picked];
      }

      const chosen = matched.filter((item) => !item.Favorite);
      const kept = matched.length - chosen.length;
      if (chosen.length === 0) return { error: kept > 0 ? '⭐ Those items are favourites, so they were kept. Use `/items fav remove:true` first to sell them.' : 'No sellable item matches that.' };
      const { bonus, pairs: pairCount } = pairs.bonusFor(loaded, chosen);
      const total = events.weekendBoost(chosen.reduce((sum, item) => sum + item.Value, 0) + bonus, 'Sales');
      const ids = new Set(chosen.map((item) => item.Id));
      data.Items = items.filter((item) => !ids.has(item.Id));
      data.Balance += total;
      const pairText = pairCount > 0 ? ` | 🧤 ${pairCount} matching ${pairCount === 1 ? 'pair' : 'pairs'}, bonus value!` : '';
      const keptText = kept > 0 ? ` | ⭐ ${kept} favourite${kept === 1 ? '' : 's'} kept` : '';
      return { text: `💰 Sold ${chosen.length === 1 ? itemLabel(chosen[0]) : `${chosen.length} items`} for ${num(total)} coins${events.weekendTag()}${pairText}${keptText}` };
    });
    if (outcome.error) return fail(interaction, outcome.error);
    if (outcome.result.error) return fail(interaction, outcome.result.error);
    return interaction.reply(`${outcome.result.text} | Balance: ${num(outcome.data.Balance)}`);
  },
);

// /help -----------------------------------------------------------------------

add(new SlashCommandBuilder().setName('help').setDescription('What this bot can do'), async (interaction) =>
  interaction.reply({
    content:
      '**LocalLuck bot**\n' +
      'No setup needed. Optional: `/link` shares your coins with your Roblox account (then say `!link` and the three words in game)\n' +
      '`/bal` `/daily` `/give` `/top`\n' +
      '`/flip` `/dice` `/wheel` gambling\n' +
      '`/inv` `/sell` items\n' +
      '`/cases` `/case` `/store caseodds` open cases, `/sticker` `/items stickers` sticker capsules\n' +
      '`/work` `/pull` `/spin` `/blackjack` `/trade`\n' +
      'More commands are grouped: `/money` (bank, loans, tax, lottery, stocks), `/career` (jobs, level, skills), `/crimes`, `/auto` (cars), `/items` (showcase, favourites, stickers, trade-ups), `/store` (buy cases, stash, Souvenir, seasons), `/games` (Wordle, UNO, tasks, dex, info) and `/admin`. Type the command and pick a subcommand.\n' +
      'Your coins and items are the same in Discord and in the Roblox script, even while you are playing there (changes made here reach the game within a few seconds).',
    flags: MessageFlags.Ephemeral,
  }),
);

require('./items/cases')({ add, num, onCooldown, fail, itemLabel });
require('./social/admin')({ add, num, fail, itemLabel });
require('./social/rigging')({ add, fail });
require('./economy/bank')({ add, num, onCooldown, fail });
require('./economy/jobs')({ add, num, fail });
require('./games/blackjack')({ add, num, fail, checkBet });
require('./core/play')({ add, fail });
require('./items/stash')({ add, num, onCooldown, fail });
require('./games/tasks')({ add, num, fail, itemLabel });
require('./social/group')({ add, num, fail });
require('./social/crime')({ add, num, fail, itemLabel });
require('./items/trade')({ add, num, fail, itemLabel });
require('./economy/garage')({ add, num, onCooldown, fail });
require('./games/lottery')({ add, num, fail });
require('./economy/taxes')({ add, num, fail });
require('./games/pulls')({ add, num, fail });
require('./items/items')({ add, num, fail, itemLabel });
require('./games/stocks')({ add, num, fail });
require('./items/seasons')({ add });
require('./items/sale')({ add, fail });
require('./items/souvenir')({ add, num, onCooldown, fail, itemLabel });
require('./items/showcase')({ add, num, fail, itemLabel });
require('./games/wordle')({ add });
require('./games/uno')({ add });
require('./items/extras')({ add, num, fail, itemLabel });
pairs({ add, num, fail, itemLabel });
require('./social/info')({ add, num, fail });
require('./social/mayor')({ add, fail });
require('./social/suggest')({ add, fail });
require('./social/setup')({ add, fail });
require('./social/serveradmin')({ add, fail });
require('./social/serverevent')({ add, fail });

// Groups: each key becomes one slash command whose subcommands are the listed
// commands (`/money loan`). Add a new feature as a normal command above, then
// list its name here. Commands not listed stay top-level. See core/fold.js.
const GROUPS = {
  admin: {
    description: 'Staff tools: admin actions, rigging and host controls',
    primary: 'admin',
    members: ['admin', 'rig', 'host'],
  },
  money: {
    description: 'Bank, loans, taxes, lottery and the stock market',
    members: ['bank', 'deposit', 'withdraw', 'loan', 'repay', 'tax', 'vault', 'fund', 'lottery', 'stocks', 'stock', 'buystock', 'sellstock', 'portfolio', 'market', 'company'],
  },
  career: {
    description: 'Jobs, levels, skills and classes',
    members: ['job', 'jobs', 'apply', 'path', 'resign', 'do', 'level', 'skills', 'train', 'class', 'respec'],
  },
  crimes: {
    description: 'Crime, police, jail and heists',
    members: ['crime', 'rob', 'heist', 'security', 'upgrades', 'wanted', 'jail', 'bail', 'escape', 'cop', 'patrol', 'track', 'arrest'],
  },
  auto: {
    description: 'Cars: dealership, garage, mechanic and chop shop',
    members: ['dealership', 'garage', 'drive', 'park', 'mechanic', 'chopshop'],
  },
  items: {
    description: 'Item tools: showcase, favourites, names, stickers, trade-ups, pairs and shop items',
    members: ['showcase', 'fav', 'pattern', 'pairs', 'name', 'unname', 'applysticker', 'stickers', 'tradeup', 'shop', 'shopinv'],
  },
  store: {
    description: 'Buy cases and capsules, stash, Souvenir packages, seasons, supply and events',
    members: ['buycase', 'buysticker', 'stash', 'caseodds', 'package', 'packages', 'souvenir', 'stickersale', 'seasons', 'supply', 'event'],
  },
  games: {
    description: 'Wordle, UNO, tasks, group games, pull collections and game info',
    members: ['wordle', 'guess', 'uno', 'task', 'answer', 'rain', 'giveaway', 'dex', 'pullodds', 'info'],
  },
};

module.exports = { commands: require('./core/fold').fold(commands, GROUPS) };
