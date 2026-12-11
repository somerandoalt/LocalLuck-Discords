'use strict';
// Pull games (Umamusume, Roblox limiteds, Doki) and the slot spin.
// Gacha tiers, pools, prices and pity come from the script's export
// (botdata.json: Gachas and Spin). A player's collection is saved in their file
// as `Collections`, the same record the script uses, and reaches the script as a
// `collect` edit while they are in the Roblox server (see store.js).
// The spin's progressive jackpot pool is shared state: while the script is online
// it owns it and the bot hands /spin over; offline the bot keeps its own pool.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const events = require('../core/events');
const shared = require('../core/shared');
const play = require('../core/play');

const POOL_FILE = path.join(__dirname, '..', '..', 'data', 'spin.json');

module.exports = function register({ add, num, fail }) {
  const lastUse = new Map();

  function cooldown(userId, key, seconds, skip) {
    if (skip || !seconds) return 0;
    const id = `${userId}:${key}`;
    const now = Date.now();
    const wait = seconds * 1000 - (now - (lastUse.get(id) || 0));
    if (wait > 0) return Math.ceil(wait / 1000);
    lastUse.set(id, now);
    return 0;
  }

  const rand = () => crypto.randomInt(0, 2 ** 40) / 2 ** 40;
  const pick = (list) => list[crypto.randomInt(0, list.length)];

  function weighted(list) {
    const total = list.reduce((sum, entry) => sum + (entry.Weight > 0 ? entry.Weight : 0), 0);
    if (total <= 0) return null;
    let roll = rand() * total;
    for (const entry of list) {
      if (!(entry.Weight > 0)) continue;
      roll -= entry.Weight;
      if (roll < 0) return entry;
    }
    return list[list.length - 1];
  }

  function gachas(interaction) {
    const loaded = game.get();
    if (!loaded || !loaded.Gachas) {
      fail(interaction, 'The pull data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
      return null;
    }
    return loaded.Gachas;
  }

  const choices = [
    { name: 'Umamusume', value: 'uma' },
    { name: 'Limited crate', value: 'limited' },
    { name: 'Doki Doki', value: 'doki' },
  ];

  const me = (interaction) => {
    const roblox = store.robloxOf(interaction.user.id);
    return { roblox, luck: (roblox ? host.luckOf(roblox) : 0) + events.luckLevel() + require('../core/serverevents').luckFor(interaction.guildId), bypass: roblox ? host.bypassOf(roblox) : {} };
  };

  function collectionOf(data, key) {
    data.Collections = data.Collections && typeof data.Collections === 'object' ? data.Collections : {};
    const found = data.Collections[key] || { Owned: {}, Pity: 0, Pulls: 0 };
    found.Owned = found.Owned || {};
    found.Pity = Number(found.Pity) || 0;
    found.Pulls = Number(found.Pulls) || 0;
    data.Collections[key] = found;
    return found;
  }

  function rollGacha(g, forcePity) {
    const tiers = forcePity ? g.Tiers.slice(0, g.PityTier) : g.Tiers;
    const tier = weighted(tiers);
    const pool = g.Pool[tier.Key];
    return { tier, name: pick(pool) };
  }

  // /pull ------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('pull')
      .setDescription('Pull a character or limited item')
      .addStringOption((o) => o.setName('game').setDescription('Which pull game').setRequired(true).addChoices(...choices))
      .addIntegerOption((o) => o.setName('count').setDescription('How many pulls (default 1)').setMinValue(1).setMaxValue(10)),
    async (interaction) => {
      const all = gachas(interaction);
      if (!all) return null;
      const key = interaction.options.getString('game');
      const g = all.List[key];
      if (!g) return fail(interaction, 'No pull game called that.');
      const count = interaction.options.getInteger('count') || 1;
      const { roblox, luck, bypass } = me(interaction);
      const wait = cooldown(interaction.user.id, 'pull', all.Cooldown, bypass.Cooldowns);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);

      let forcedUses = 0;
      const out = store.edit(interaction.user.id, (data) => {
        const cost = g.Price * count;
        if (data.Balance < cost) return { error: `${count > 1 ? `${count} pulls cost` : 'A pull costs'} ${num(cost)} coins. You have ${num(data.Balance)}.` };
        const collection = collectionOf(data, key);
        data.Balance -= cost;
        const lines = [];
        let best = null;
        for (let i = 0; i < count; i += 1) {
          collection.Pulls += 1;
          collection.Pity += 1;
          const forcePity = g.PityEvery > 0 && collection.Pity >= g.PityEvery;
          let rolled = null;
          const forced = roblox ? host.forcedFor(roblox, 'Pull') : null;
          if (forced && (forced.Left < 0 || forced.Left > forcedUses)) {
            const wanted = forced.Tier || g.Tiers[0].Key;
            const tier = g.Tiers.find((t) => t.Key === wanted);
            if (tier && g.Pool[tier.Key] && g.Pool[tier.Key].length > 0) {
              rolled = { tier, name: pick(g.Pool[tier.Key]) };
              forcedUses += 1;
            }
          }
          rolled = rolled || host.luckyRoll(luck, () => rollGacha(g, forcePity), (r) => g.Tiers.length - g.Tiers.findIndex((t) => t.Key === r.tier.Key));
          const tierIndex = g.Tiers.findIndex((t) => t.Key === rolled.tier.Key);
          if (tierIndex < g.PityTier) collection.Pity = 0;
          const owned = collection.Owned[rolled.name] || 0;
          collection.Owned[rolled.name] = owned + 1;
          let status = '✨ NEW!';
          if (owned > 0) {
            const refund = events.weekendBoost(rolled.tier.Refund, 'Refunds');
            data.Balance += refund;
            status = `🔁 Duplicate, +${num(refund)} refund`;
          }
          lines.push(`${rolled.tier.Mark} **${rolled.tier.Label}** ${rolled.name} ${status}${forcePity ? ' 🎯 Pity' : ''}`);
          if (!best || tierIndex < best.index) best = { index: tierIndex, line: lines[lines.length - 1] };
        }
        return { lines, topPull: best && best.index === 0, pity: Math.max(1, g.PityEvery - collection.Pity) };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      for (let i = 0; i < forcedUses; i += 1) host.useForce(roblox, 'Pull');

      const { lines, topPull, pity } = out.result;
      const flair = topPull ? `${g.Flair} ` : '';
      return interaction.reply(`${flair}${g.Emoji} ${interaction.user} — ${g.Title}${count > 1 ? ` x${count}` : ''}\n${lines.join('\n')}\n🎯 Pity in ${pity} pulls | Balance: ${num(out.data.Balance)}`);
    },
  );

  // /dex -------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('dex')
      .setDescription('Your pull collection')
      .addStringOption((o) => o.setName('game').setDescription('Which pull game').setRequired(true).addChoices(...choices))
      .addUserOption((o) => o.setName('user').setDescription('Someone else (default you)')),
    async (interaction) => {
      const all = gachas(interaction);
      if (!all) return null;
      const g = all.List[interaction.options.getString('game')];
      if (!g) return fail(interaction, 'No pull game called that.');
      const target = interaction.options.getUser('user') || interaction.user;
      const found = store.view(target.id);
      if (found.error) return fail(interaction, target.id === interaction.user.id ? found.error : `${target.username} has not linked a Roblox account.`);
      const collection = collectionOf(found.data, interaction.options.getString('game'));
      const tierLines = [];
      let have = 0;
      let total = 0;
      for (const tier of g.Tiers) {
        const pool = g.Pool[tier.Key] || [];
        const owned = pool.filter((name) => (collection.Owned[name] || 0) > 0);
        have += owned.length;
        total += pool.length;
        const names = owned.length ? owned.map((name) => `${name}${collection.Owned[name] > 1 ? ` x${collection.Owned[name]}` : ''}`).join(', ') : '—';
        tierLines.push(`${tier.Mark} **${tier.Label}** ${owned.length}/${pool.length}: ${names}`);
      }
      const text = `${g.Emoji} **${target.username}'s ${g.Title}** — ${have}/${total} | ${collection.Pulls} pulls | 🎯 ${g.Tiers[g.PityTier - 1].Label}+ in ${Math.max(1, g.PityEvery - collection.Pity)} pulls\n${tierLines.join('\n')}`;
      return interaction.reply({ content: text.length > 1950 ? `${text.slice(0, 1940)}…` : text, flags: 64 });
    },
  );

  // /pullodds --------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('pullodds').setDescription('Odds, prices and pity for every pull game'), async (interaction) => {
    const all = gachas(interaction);
    if (!all) return null;
    const lines = all.Order.map((key) => {
      const g = all.List[key];
      const total = g.Tiers.reduce((sum, t) => sum + t.Weight, 0);
      const parts = g.Tiers.map((t) => `${t.Label} ${((t.Weight / total) * 100).toFixed(1)}%`);
      return `${g.Emoji} **${g.Title}** (${num(g.Price)} coins, ${g.Tiers[g.PityTier - 1].Label}+ guaranteed every ${g.PityEvery}): ${parts.join(' | ')}`;
    });
    return interaction.reply({ content: lines.join('\n'), flags: 64 });
  });

  // /spin ------------------------------------------------------------------------
  function readPool(spin) {
    try {
      return Number(JSON.parse(fs.readFileSync(POOL_FILE, 'utf8')).pool) || 0;
    } catch (error) {
      return Number(spin.Jackpot && spin.Jackpot.Pool) || 0;
    }
  }

  function writePool(value) {
    try {
      fs.mkdirSync(path.dirname(POOL_FILE), { recursive: true });
      fs.writeFileSync(POOL_FILE, JSON.stringify({ pool: value }));
    } catch (error) {
      console.warn('Could not save the spin jackpot pool:', error.message);
    }
  }

  // Several spins at once (the script's !multispin): normal odds for each spin,
  // then a bonus on the total winnings for the highest tier reached.
  async function multiSpin(interaction, count) {
    const loaded = game.get();
    if (!loaded || !loaded.Spin) return fail(interaction, 'The spin data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
    const spin = loaded.Spin;
    const multi = loaded.MultiSpin || { Enabled: true, MinSpins: 2, MaxSpins: 50, CooldownPerSpin: 1, BonusTiers: [] };
    if (!spin.Enabled) return fail(interaction, '🔴 The slot machine is closed right now.');
    if (!multi.Enabled) return fail(interaction, '🔴 Multi spin is turned off.');
    if (count < multi.MinSpins || count > multi.MaxSpins) return fail(interaction, `Multi spin takes ${multi.MinSpins} to ${multi.MaxSpins} spins.`);
    const { roblox, luck, bypass } = me(interaction);
    const wait = cooldown(interaction.user.id, 'spin', spin.Cooldown, bypass.Cooldowns);
    if (wait) return fail(interaction, `⏳ Please wait ${wait}s before spinning again.`);

    let forcedUses = 0;
    const out = store.edit(interaction.user.id, (data) => {
      const cost = (spin.Cost || 0) * count;
      if (cost > 0 && data.Balance < cost) return { error: `${count} spins cost ${num(cost)} coins. You have ${num(data.Balance)}.` };
      const jackpot = spin.Jackpot || {};
      let pool = jackpot.Enabled ? readPool(spin) : 0;
      let total = 0;
      let wins = 0;
      let jackpots = 0;
      let poolPaid = 0;
      let best = null;
      for (let i = 0; i < count; i += 1) {
        const forced = roblox ? host.forcedFor(roblox, 'Spin') : null;
        let result;
        if (forced && forced.Result && (forced.Left < 0 || forced.Left > forcedUses)) {
          result = forced.Result;
          forcedUses += 1;
        } else {
          result = host.luckyRoll(luck, () => weighted(spin.Results), (r) => Number(r.Payout) || 0);
        }
        if (!result) return { error: 'No valid spin odds are configured.' };
        let payout = Number(result.Payout) || 0;
        const isJackpot = String(result.Name).toLowerCase() === 'jackpot';
        if (jackpot.Enabled) {
          if (payout <= 0) {
            const added = spin.Cost > 0 ? Math.floor(spin.Cost * (jackpot.ContributionRate || 0)) : jackpot.FlatPerLoss || 0;
            pool = Math.min(jackpot.MaxPool || pool, pool + Math.max(0, added));
          } else if (isJackpot) {
            poolPaid += pool;
            payout += pool;
            pool = jackpot.Seed || 0;
          }
        }
        payout = events.weekendBoost(payout, 'Games');
        if (payout > 0) {
          total += payout;
          wins += 1;
          if (isJackpot) jackpots += 1;
          if (!best || (Number(result.Payout) || 0) > (Number(best.Payout) || 0)) best = result;
        }
      }
      if (jackpot.Enabled) writePool(pool);
      const rate = (multi.BonusTiers || []).reduce((top, tier) => (count >= tier.Spins && tier.Bonus > top ? tier.Bonus : top), 0);
      const bonus = total > 0 && rate > 0 ? Math.floor(total * rate + 0.5) : 0;
      data.Balance += total + bonus - cost;
      if (wins === 0) return { text: `🎰 Multi spin x${count} | ❌ No wins this time.` };
      const extra = `${jackpots > 0 ? ` | 💎 Jackpots: ${jackpots}` : ''}${poolPaid > 0 ? ` | 🏆 Pool: ${num(poolPaid)}` : ''}`;
      return { text: `🎰 Multi spin x${count} | ${wins} ${wins === 1 ? 'win' : 'wins'} | Best: ${best.Message}${extra} | 💰 Won: ${num(total + bonus)}${bonus > 0 ? ` (bonus ${num(bonus)})` : ''}${events.weekendTag()}` };
    });
    if (out.error) return fail(interaction, out.error);
    if (out.result.error) return fail(interaction, out.result.error);
    for (let i = 0; i < forcedUses; i += 1) host.useForce(roblox, 'Spin');
    // Like the script: the wait after a multi spin grows with the number of spins.
    if (!bypass.Cooldowns) lastUse.set(`${interaction.user.id}:spin`, Date.now() + (spin.Cooldown || 0) * 1000 * (count * (multi.CooldownPerSpin || 1) - 1));
    return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
  }

  add(new SlashCommandBuilder().setName('spin').setDescription('Spin the slot machine').addIntegerOption((o) => o.setName('count').setDescription('Several spins at once (2 to 50, 1 coin each): more spins, bigger bonus').setMinValue(2).setMaxValue(50)), async (interaction) => {
    const count = interaction.options.getInteger('count');
    // The script owns the jackpot pool while it runs.
    if (!shared.standalone()) return play.respond(interaction, count ? `multispin ${count}` : 'spin', false);
    if (count) return multiSpin(interaction, count);

    const loaded = game.get();
    if (!loaded || !loaded.Spin) return fail(interaction, 'The spin data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
    const spin = loaded.Spin;
    if (!spin.Enabled) return fail(interaction, '🔴 The slot machine is closed right now.');
    const { roblox, luck, bypass } = me(interaction);
    const wait = cooldown(interaction.user.id, 'spin', spin.Cooldown, bypass.Cooldowns);
    if (wait) return fail(interaction, `⏳ Please wait ${wait}s before spinning again.`);

    let used = false;
    const out = store.edit(interaction.user.id, (data) => {
      if (spin.Cost > 0 && data.Balance < spin.Cost) return { error: `A spin costs ${num(spin.Cost)} coins. You have ${num(data.Balance)}.` };
      const forced = roblox ? host.forcedFor(roblox, 'Spin') : null;
      let result;
      if (forced && forced.Result && (forced.Left < 0 || forced.Left > 0)) {
        result = forced.Result;
        used = true;
      } else {
        result = host.luckyRoll(luck, () => weighted(spin.Results), (r) => Number(r.Payout) || 0);
      }
      if (!result) return { error: 'No valid spin odds are configured.' };
      if (spin.Cost > 0) data.Balance -= spin.Cost;

      const jackpot = spin.Jackpot || {};
      let payout = Number(result.Payout) || 0;
      let fromPool = 0;
      if (jackpot.Enabled) {
        let pool = readPool(spin);
        if (payout <= 0) {
          const added = spin.Cost > 0 ? Math.floor(spin.Cost * (jackpot.ContributionRate || 0)) : jackpot.FlatPerLoss || 0;
          pool = Math.min(jackpot.MaxPool || pool, pool + Math.max(0, added));
        } else if (String(result.Name).toLowerCase() === 'jackpot') {
          fromPool = pool;
          payout += pool;
          pool = jackpot.Seed || 0;
        }
        writePool(pool);
      }
      payout = events.weekendBoost(payout, 'Games');
      if (payout > 0) data.Balance += payout;
      const won = payout > 0 ? ` | 💰 Won: ${num(payout)}${events.weekendTag()}${fromPool > 0 ? ` (🏆 pool ${num(fromPool)} included)` : ''}` : '';
      return { text: `🎰 ${result.Symbols.join(' ')} | ${result.Message}${won}` };
    });
    if (out.error) return fail(interaction, out.error);
    if (out.result.error) return fail(interaction, out.result.error);
    if (used) host.useForce(roblox, 'Spin');
    return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
  });
};
