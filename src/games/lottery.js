'use strict';
// Powerball style lottery: five numbers from 69 plus a Powerball from 26, the
// script's own prizes, odds and six hour draws. State is the `Lottery` section of
// settings.json, shared with the script (see shared.js for who runs it when).
// Winnings are paid straight into players' saved data.

const crypto = require('crypto');
const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const shared = require('../core/shared');
const play = require('../core/play');

const DEFAULTS = {
  Enabled: true,
  TicketPrice: 100,
  WhiteCount: 5,
  WhiteMax: 69,
  PowerMax: 26,
  JackpotSeed: 100000,
  JackpotShare: 0.6,
  DrawSeconds: 21600,
  MaxBuy: 25,
  MaxTickets: 100,
  Tiers: [
    { White: 5, Power: true },
    { White: 5, Power: false, Prize: 250000 },
    { White: 4, Power: true, Prize: 25000 },
    { White: 4, Power: false, Prize: 5000 },
    { White: 3, Power: true, Prize: 5000 },
    { White: 3, Power: false, Prize: 350 },
    { White: 2, Power: true, Prize: 350 },
    { White: 1, Power: true, Prize: 200 },
    { White: 0, Power: true, Prize: 200 },
  ],
};

module.exports = function register({ add, num, fail }) {
  const floor = Math.floor;
  const cooldowns = new Map();

  function cfg() {
    const loaded = game.get();
    return { ...DEFAULTS, ...((loaded && loaded.Lottery) || {}) };
  }

  function load() {
    const file = shared.readJson(shared.SETTINGS) || { Version: 1 };
    const L = cfg();
    const S = file.Lottery || {};
    file.Lottery = {
      Version: 1,
      Enabled: S.Enabled !== false,
      Jackpot: Number.isFinite(S.Jackpot) ? S.Jackpot : L.JackpotSeed,
      Period: Number.isFinite(S.Period) ? S.Period : null,
      Draws: S.Draws || 0,
      Tickets: S.Tickets || {},
      Names: S.Names || {},
      Claims: S.Claims || {},
      Last: S.Last || null,
    };
    return file;
  }

  const save = (file) => shared.writeJson(shared.SETTINGS, file);

  // Odds -------------------------------------------------------------------------
  function choose(n, k) {
    let result = 1;
    for (let i = 1; i <= k; i += 1) result = (result * (n - k + i)) / i;
    return result;
  }

  function tierOdds(L, tier) {
    const ways = choose(L.WhiteCount, tier.White) * choose(L.WhiteMax - L.WhiteCount, L.WhiteCount - tier.White);
    const white = ways / choose(L.WhiteMax, L.WhiteCount);
    const power = tier.Power ? 1 / L.PowerMax : (L.PowerMax - 1) / L.PowerMax;
    return 1 / (white * power);
  }

  function oddsText(L, tier) {
    const odds = tierOdds(L, tier);
    return odds >= 100 ? `1 in ${num(odds)}` : `1 in ${odds.toFixed(1)}`;
  }

  const tierName = (tier) => `${tier.White}${tier.Power ? ' + Powerball' : ''}`;

  // Tickets and draws --------------------------------------------------------------
  function pickNumbers(L) {
    const pool = Array.from({ length: L.WhiteMax }, (_, i) => i + 1);
    for (let i = 0; i < L.WhiteCount; i += 1) {
      const swap = crypto.randomInt(i, pool.length);
      [pool[i], pool[swap]] = [pool[swap], pool[i]];
    }
    return { W: pool.slice(0, L.WhiteCount).sort((a, b) => a - b), P: crypto.randomInt(1, L.PowerMax + 1) };
  }

  const numberText = (whites, power) => `${whites.map((n) => String(n).padStart(2, '0')).join(', ')} | PB ${String(power).padStart(2, '0')}`;

  function tierOf(L, ticket, whites, power) {
    const drawn = new Set(whites);
    const hits = ticket.W.filter((n) => drawn.has(n)).length;
    const powerHit = ticket.P === power;
    const index = L.Tiers.findIndex((tier) => tier.White === hits && tier.Power === powerHit);
    return index < 0 ? null : { tier: L.Tiers[index], index };
  }

  function pay(S, userId, amount) {
    if (store.readPlayer(userId)) {
      store.editRoblox(userId, (data) => {
        data.Balance = (data.Balance || 0) + amount;
      });
    } else {
      S.Claims[userId] = (S.Claims[userId] || 0) + amount;
    }
  }

  // Draws, pays winners and starts the next round. Returns the announcement.
  function runDraw(L, S) {
    const { W: whites, P: power } = pickNumbers(L);
    const owed = {};
    const jackpotWinners = [];
    let tickets = 0;
    let wins = 0;

    for (const [userId, list] of Object.entries(S.Tickets)) {
      for (const ticket of list) {
        tickets += 1;
        const found = tierOf(L, ticket, whites, power);
        if (!found) continue;
        wins += 1;
        if (found.tier.Prize) owed[userId] = (owed[userId] || 0) + found.tier.Prize;
        else jackpotWinners.push(userId);
      }
    }

    const jackpot = S.Jackpot;
    const won = jackpotWinners.length > 0;
    const share = won ? floor(jackpot / jackpotWinners.length) : 0;
    const names = jackpotWinners.map((id) => S.Names[id] || id);
    for (const userId of jackpotWinners) owed[userId] = (owed[userId] || 0) + share;
    for (const [userId, amount] of Object.entries(owed)) pay(S, userId, amount);

    S.Last = { Whites: whites, Power: power, Time: floor(Date.now() / 1000), Tickets: tickets, Jackpot: jackpot, JackpotWinners: names, JackpotShare: share };
    S.Draws += 1;
    S.Tickets = {};
    S.Names = {};
    if (won) S.Jackpot = L.JackpotSeed;

    return won
      ? `🎟️ Lottery draw: ${numberText(whites, power)}\n🎉 JACKPOT! ${names.join(', ')} won ${num(share)} coins!`
      : `🎟️ Lottery draw: ${numberText(whites, power)}\n🎟️ Nobody won the jackpot, it rolls over to ${num(S.Jackpot)} coins. ${num(tickets)} ${tickets === 1 ? 'ticket' : 'tickets'} sold, ${num(wins)} winning.`;
  }

  const periodNow = (L) => floor(Date.now() / 1000 / L.DrawSeconds);
  const nextDrawIn = (L, S) => Math.max(0, ((S.Period || 0) + 1) * L.DrawSeconds - floor(Date.now() / 1000));

  // The clock: while the script is offline the bot holds the draws.
  function tick() {
    if (!shared.standalone()) return;
    const file = load();
    const L = cfg();
    const S = file.Lottery;
    const now = periodNow(L);
    if (S.Period === null) {
      S.Period = now;
      save(file);
    } else if (L.Enabled && S.Enabled && S.Period < now) {
      const text = runDraw(L, S);
      S.Period = now;
      save(file);
      console.log(text.replace(/\n/g, ' | '));
    }
  }
  setInterval(() => {
    try {
      tick();
    } catch (error) {
      console.error('Lottery tick failed:', error.message);
    }
  }, 60000).unref();

  // /lottery ------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('lottery')
      .setDescription('Powerball lottery: jackpot, tickets, odds and the last draw')
      .addStringOption((o) =>
        o
          .setName('action')
          .setDescription('What to do (default: show the jackpot)')
          .addChoices(
            { name: 'buy quick pick tickets', value: 'buy' },
            { name: 'pick your own numbers', value: 'pick' },
            { name: 'my tickets', value: 'tickets' },
            { name: 'prizes and odds', value: 'odds' },
            { name: 'last draw', value: 'last' },
          ),
      )
      .addIntegerOption((o) => o.setName('count').setDescription('Tickets to buy (default 1)').setMinValue(1).setMaxValue(25))
      .addStringOption((o) => o.setName('numbers').setDescription('For pick: five different numbers 1-69, then the Powerball 1-26, like 4 11 23 38 60 9')),
    async (interaction) => {
      const action = interaction.options.getString('action') || '';
      const count = interaction.options.getInteger('count') || 1;
      const numbers = interaction.options.getString('numbers') || '';

      // The script is running: it owns the lottery, so ask it.
      if (!shared.standalone()) {
        const text = action === 'buy' ? `lottery buy ${count}` : action === 'pick' ? `lottery pick ${numbers}` : `lottery ${action}`;
        return play.respond(interaction, text.trim(), false);
      }

      const L = cfg();
      const file = load();
      const S = file.Lottery;
      const userId = store.robloxOf(interaction.user.id);
      if (!S.Enabled || !L.Enabled) return interaction.reply({ content: '🔒 The lottery is closed.', flags: 64 });
      if (S.Period === null) S.Period = periodNow(L);

      if (action === 'odds') {
        const lines = L.Tiers.map((tier) => `${tierName(tier)}: ${tier.Prize ? `${num(tier.Prize)} coins` : 'JACKPOT'} (${oddsText(L, tier)})`);
        const any = L.Tiers.reduce((sum, tier) => sum + 1 / tierOdds(L, tier), 0);
        return interaction.reply(`🎟️ **Prizes**\n${lines.join('\n')}\nA ticket costs ${num(L.TicketPrice)} coins. Any prize: 1 in ${(1 / any).toFixed(1)}. Same odds as the real Powerball.`);
      }

      if (action === 'last') {
        const last = S.Last;
        if (!last) return interaction.reply('🎟️ There has been no draw yet.');
        let text = `🎟️ Last draw (${shared.duration(floor(Date.now() / 1000) - last.Time)} ago): ${numberText(last.Whites, last.Power)} | ${num(last.Tickets || 0)} tickets`;
        if (last.JackpotWinners && last.JackpotWinners.length) text += `\n🎉 Jackpot won by ${last.JackpotWinners.join(', ')}: ${num(last.JackpotShare || 0)} coins`;
        return interaction.reply(text);
      }

      if (!userId) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const key = String(userId);

      // Winnings kept while the player was away.
      let collected = '';
      if (S.Claims[key] > 0) {
        const amount = S.Claims[key];
        delete S.Claims[key];
        store.editRoblox(userId, (data) => {
          data.Balance = (data.Balance || 0) + amount;
        });
        collected = `🎟️ You collected ${num(amount)} coins of lottery winnings.\n`;
      }

      const held = (S.Tickets[key] || []).length;

      if (action === 'tickets') {
        save(file);
        const list = S.Tickets[key] || [];
        if (list.length === 0) return interaction.reply({ content: `${collected}🎟️ You have no tickets for the next draw. Use \`/money lottery action:buy\`.`, flags: 64 });
        const shown = list.slice(0, 8).map((t) => numberText(t.W, t.P)).join(' / ');
        return interaction.reply({ content: `${collected}🎟️ You have ${num(list.length)} ${list.length === 1 ? 'ticket' : 'tickets'}: ${shown}${list.length > 8 ? ' ...' : ''}`, flags: 64 });
      }

      if (action === 'buy' || action === 'pick') {
        if (Date.now() - (cooldowns.get(key) || 0) < 2000) return fail(interaction, 'Please wait a moment.');
        let manual = null;
        let amount = count;
        if (action === 'pick') {
          const values = numbers.split(/[\s,]+/).filter(Boolean).map(Number);
          const power = values.pop();
          const valid =
            values.length === L.WhiteCount &&
            new Set(values).size === values.length &&
            values.every((n) => Number.isInteger(n) && n >= 1 && n <= L.WhiteMax) &&
            Number.isInteger(power) && power >= 1 && power <= L.PowerMax;
          if (!valid) return fail(interaction, `Give ${L.WhiteCount} different numbers from 1 to ${L.WhiteMax} and a Powerball from 1 to ${L.PowerMax}, like \`4 11 23 38 60 9\`.`);
          manual = { W: values.sort((a, b) => a - b), P: power };
          amount = 1;
        }
        if (held + amount > L.MaxTickets) return fail(interaction, `You can hold ${num(L.MaxTickets)} tickets per draw and have ${num(held)}.`);
        const price = amount * L.TicketPrice;
        const out = store.editRoblox(userId, (data) => {
          if ((data.Balance || 0) < price) return { error: `${num(amount)} ${amount === 1 ? 'ticket' : 'tickets'} cost ${num(price)} coins. You have ${num(data.Balance || 0)}.` };
          data.Balance -= price;
          return {};
        });
        if (out.result.error) return fail(interaction, out.result.error);
        cooldowns.set(key, Date.now());
        const tickets = Array.from({ length: amount }, () => manual || pickNumbers(L));
        S.Tickets[key] = (S.Tickets[key] || []).concat(tickets);
        S.Names[key] = store.nameOf(userId) || key;
        S.Jackpot += floor(price * L.JackpotShare);
        save(file);
        const shown = amount <= 3 ? ` | ${numberText(tickets[0].W, tickets[0].P)}` : '';
        return interaction.reply(`${collected}🎟️ ${interaction.user} bought ${num(amount)} ${amount === 1 ? 'ticket' : 'tickets'} for ${num(price)} coins${shown} | Jackpot ${num(S.Jackpot)} | Draw in ${shared.duration(nextDrawIn(L, S))}`);
      }

      save(file);
      return interaction.reply(`${collected}🎟️ **Lottery** | Jackpot ${num(S.Jackpot)} coins | Next draw in ${shared.duration(nextDrawIn(L, S))} | Your tickets: ${num(held)} | Ticket ${num(L.TicketPrice)} coins`);
    },
  );
};
