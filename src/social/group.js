'use strict';
// Group features for a Discord server:
//   /rain       drop coins in the channel, the first few players to press Catch share them
//   /giveaway   a timed coin giveaway people join with a button (admins can make free ones)
//   /heist      a crew robs the bank vault together: more people, better odds, shared loot
// Escrowed coins (rain, giveaway) are kept in data/group.json so a restart can
// refund or finish them.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const crime = require('./crime');

const FILE = path.join(__dirname, '..', '..', 'data', 'group.json');
const EPHEMERAL = MessageFlags.Ephemeral;
const NO_PINGS = { parse: [] };

let client = null;
let saved = { rains: {}, giveaways: {} };
const timers = new Map();
const lobbies = new Map(); // heist lobbies by id

try {
  if (fs.existsSync(FILE)) saved = { rains: {}, giveaways: {}, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (error) {
  console.warn('group.json is damaged, starting empty');
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(saved));
  } catch (error) {
    // not fatal
  }
}

const id8 = () => crypto.randomBytes(4).toString('hex');
const random = () => crypto.randomInt(0, 2 ** 40) / 2 ** 40;
const between = (pair) => pair[0] + Math.floor(random() * (pair[1] - pair[0] + 1));

function parseAmount(text, balance) {
  const t = String(text || '').trim().toLowerCase().replace(/,/g, '');
  if (t === 'all') return balance;
  if (t === 'half') return Math.floor(balance / 2);
  const m = t.match(/^(\d+(?:\.\d+)?)([kmb])?$/);
  return m ? Math.floor(Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1)) : null;
}

module.exports = function register({ add, num, fail }) {
  const credit = (discordId, amount) => store.edit(discordId, (data) => {
    data.Balance = (data.Balance || 0) + amount;
  });

  async function editMessage(ref, payload) {
    if (!client || !ref) return;
    try {
      const channel = await client.channels.fetch(ref.channelId);
      const message = await channel.messages.fetch(ref.messageId);
      await message.edit(payload);
    } catch (error) {
      // The message may be gone.
    }
  }

  const button = (customId, label, style, disabled = false) => new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setDisabled(disabled);
  const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);

  // /rain ----------------------------------------------------------------------
  const rainText = (r, ended) => {
    const share = Math.floor(r.amount / r.winners);
    const names = r.claimed.map((id) => `<@${id}>`).join(', ');
    return `${ended ? '☔' : '🌧️'} <@${r.owner}> made it rain **${num(r.amount)}** coins! Up to ${r.winners} players get ${num(share)} each. ${ended ? 'It stopped raining.' : 'Press **Catch** quickly!'}\nCaught (${r.claimed.length}/${r.winners}): ${names || 'nobody yet'}`;
  };

  async function endRain(r) {
    if (!saved.rains[r.id]) return;
    delete saved.rains[r.id];
    clearTimeout(timers.get(r.id));
    timers.delete(r.id);
    const share = Math.floor(r.amount / r.winners);
    const back = r.amount - share * r.claimed.length;
    if (back > 0) credit(r.owner, back);
    persist();
    await editMessage(r.ref, { content: `${rainText(r, true)}${back > 0 ? `\n↩️ ${num(back)} unclaimed coins went back to <@${r.owner}>.` : ''}`, components: [row(button(`rain:${r.id}`, 'Catch', ButtonStyle.Success, true))], allowedMentions: NO_PINGS });
  }

  add(
    new SlashCommandBuilder()
      .setName('rain')
      .setDescription('Make it rain: the first players to press Catch share your coins')
      .addStringOption((o) => o.setName('amount').setDescription('Total coins, like 1000 or 5k').setRequired(true))
      .addIntegerOption((o) => o.setName('winners').setDescription('How many players can catch it (default 5)').setMinValue(1).setMaxValue(25)),
    async (interaction) => {
      const winners = interaction.options.getInteger('winners') || 5;
      const view = store.view(interaction.user.id);
      if (view.error) return fail(interaction, view.error);
      const amount = parseAmount(interaction.options.getString('amount'), view.data.Balance || 0);
      if (!amount || amount < winners * 10) return fail(interaction, `Use at least ${winners * 10} coins (10 per winner), like \`1000\` or \`5k\`.`);
      if (amount > (view.data.Balance || 0)) return fail(interaction, `You only have ${num(view.data.Balance || 0)} coins.`);
      credit(interaction.user.id, -amount);
      const r = { id: id8(), owner: interaction.user.id, amount, winners, claimed: [], ref: null, endsAt: Date.now() + 60000 };
      await interaction.reply({ content: rainText(r, false), components: [row(button(`rain:${r.id}`, 'Catch', ButtonStyle.Success))], allowedMentions: NO_PINGS });
      const message = await interaction.fetchReply();
      r.ref = { channelId: message.channelId, messageId: message.id };
      saved.rains[r.id] = r;
      persist();
      timers.set(r.id, setTimeout(() => endRain(r), 60000));
      return null;
    },
  );

  // /giveaway ----------------------------------------------------------------------
  const giveawayText = (g, ended, winnersList) => {
    const head = `🎁 **Giveaway** by <@${g.owner}>: **${num(g.prize)}** coins${g.winners > 1 ? ` split between ${g.winners} winners` : ''}${g.free ? ' (free)' : ''}`;
    if (!ended) return `${head}\nEnds <t:${Math.floor(g.endsAt / 1000)}:R>. Press **Join** to enter (press again to leave). Entered: ${g.entrants.length}`;
    return `${head}\n${winnersList.length ? `🏆 Winner${winnersList.length > 1 ? 's' : ''}: ${winnersList.map((id) => `<@${id}>`).join(', ')}` : 'Nobody entered.'}`;
  };

  async function endGiveaway(g) {
    if (!saved.giveaways[g.id]) return;
    delete saved.giveaways[g.id];
    clearTimeout(timers.get(g.id));
    timers.delete(g.id);
    const pool = [...g.entrants];
    const winnersList = [];
    while (winnersList.length < g.winners && pool.length > 0) winnersList.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
    if (winnersList.length > 0) {
      const share = Math.floor(g.prize / winnersList.length);
      for (const winner of winnersList) credit(winner, share);
      const left = g.prize - share * winnersList.length;
      if (left > 0 && !g.free) credit(g.owner, left);
    } else if (!g.free) {
      credit(g.owner, g.prize);
    }
    persist();
    await editMessage(g.ref, { content: giveawayText(g, true, winnersList), components: [row(button(`gw:${g.id}`, 'Join', ButtonStyle.Primary, true))], allowedMentions: NO_PINGS });
  }

  function armGiveaway(g) {
    timers.set(g.id, setTimeout(() => endGiveaway(g), Math.max(1000, g.endsAt - Date.now())));
  }

  add(
    new SlashCommandBuilder()
      .setName('giveaway')
      .setDescription('Run a coin giveaway people join with a button')
      .addStringOption((o) => o.setName('prize').setDescription('Total coins, like 5000 or 10k').setRequired(true))
      .addIntegerOption((o) => o.setName('minutes').setDescription('How long it runs (1-1440, default 10)').setMinValue(1).setMaxValue(1440))
      .addIntegerOption((o) => o.setName('winners').setDescription('How many winners (default 1)').setMinValue(1).setMaxValue(10))
      .addBooleanOption((o) => o.setName('free').setDescription('Admins only: the prize does not come out of your balance')),
    async (interaction) => {
      const view = store.view(interaction.user.id);
      if (view.error) return fail(interaction, view.error);
      const free = interaction.options.getBoolean('free') === true;
      if (free && !host.isAdmin(interaction.user.id)) return fail(interaction, 'Only bot admins can make free giveaways.');
      const prize = parseAmount(interaction.options.getString('prize'), view.data.Balance || 0);
      const winners = interaction.options.getInteger('winners') || 1;
      if (!prize || prize < winners) return fail(interaction, 'Use a prize like `5000` or `10k`.');
      if (!free && prize > (view.data.Balance || 0)) return fail(interaction, `You only have ${num(view.data.Balance || 0)} coins.`);
      if (!free) credit(interaction.user.id, -prize);
      const minutes = interaction.options.getInteger('minutes') || 10;
      const g = { id: id8(), owner: interaction.user.id, prize, winners, free, entrants: [], ref: null, endsAt: Date.now() + minutes * 60000 };
      await interaction.reply({ content: giveawayText(g, false), components: [row(button(`gw:${g.id}`, 'Join', ButtonStyle.Primary))], allowedMentions: NO_PINGS });
      const message = await interaction.fetchReply();
      g.ref = { channelId: message.channelId, messageId: message.id };
      saved.giveaways[g.id] = g;
      persist();
      armGiveaway(g);
      return null;
    },
  );

  // /heist -----------------------------------------------------------------------
  const MAX_CREW = 6;
  const MIN_CREW = 2;
  const heistText = (l, note) => `🏦 **Bank heist** led by <@${l.leader}>! Crew (${l.crew.length}/${MAX_CREW}): ${l.crew.map((id) => `<@${id}>`).join(', ')}\nEvery extra crew member raises the odds and the loot is shared. Press **Join** within a minute (needs ${MIN_CREW}+ players), or the leader can press **Go**.${note ? `\n${note}` : ''}`;

  async function runHeist(l) {
    if (!lobbies.has(l.id)) return;
    lobbies.delete(l.id);
    clearTimeout(timers.get(l.id));
    const data = game.get();
    const bank = data && data.Crime && data.Crime.Targets.find((t) => t.Key === 'bank');
    if (!bank) return editMessage(l.ref, { content: '🏦 The heist was called off: crime data is missing (run `!exportbot`).', components: [], allowedMentions: NO_PINGS });

    // Jailed players cannot take part.
    const crew = [];
    const out = [];
    for (const discordId of l.crew) {
      const roblox = store.robloxOf(discordId);
      let jailed = false;
      crime.withRecord(roblox, ({ jailed: isJailed }) => {
        jailed = isJailed();
      });
      (jailed ? out : crew).push(discordId);
    }
    if (crew.length < MIN_CREW) {
      return editMessage(l.ref, { content: `🏦 The heist was called off: not enough free crew members.${out.length ? ` (In jail: ${out.map((id) => `<@${id}>`).join(', ')})` : ''}`, components: [], allowedMentions: NO_PINGS });
    }

    const luck = Math.max(...crew.map((id) => host.luckOf(store.robloxOf(id))));
    const chance = Math.min(0.8, Math.max(0.15, bank.Chance + 0.1 * (crew.length - 1)));
    const success = host.luckyRoll(luck, () => random() < chance, (won) => (won ? 1 : 0));
    const lines = [];
    if (success) {
      const total = Math.floor(between(bank.Loot) * crew.length * 1.5);
      const share = Math.floor(total / crew.length);
      for (const discordId of crew) {
        credit(discordId, share);
        crime.withRecord(store.robloxOf(discordId), ({ addHeat, stars }) => addHeat(bank.Heat * 0.7, bank.Bounty * 0.7));
      }
      lines.push(`💰 The crew cracked the vault and got away with **${num(total)}** coins: ${num(share)} each! The police are on their trail (wanted).`);
    } else {
      lines.push(`🚨 The heist went wrong (${Math.round(chance * 100)}% odds). Everyone was fined.`);
      for (const discordId of crew) {
        const roblox = store.robloxOf(discordId);
        const balance = (store.view(discordId).data || {}).Balance || 0;
        const fine = Math.min(balance, between(bank.Fine));
        if (fine > 0) credit(discordId, -fine);
        let caught = false;
        crime.withRecord(roblox, ({ addHeat, lockUp, jailTime, stars }) => {
          addHeat(bank.Heat * 0.5, bank.Bounty * 0.5);
          if (random() < bank.JailChance) {
            lockUp(jailTime(Math.max(1, stars())), 'on a failed bank heist');
            caught = true;
          }
        });
        lines.push(`• <@${discordId}> lost ${num(fine)} coins${caught ? ' and was thrown in jail' : ''}`);
      }
    }
    return editMessage(l.ref, { content: `${heistText({ ...l, crew }, '')}\n\n${lines.join('\n')}`, components: [], allowedMentions: NO_PINGS });
  }

  add(new SlashCommandBuilder().setName('heist').setDescription('Start a crew bank heist: more players, better odds, shared loot'), async (interaction) => {
    const data = game.get();
    if (!data || !data.Crime || !data.Crime.Enabled) return fail(interaction, 'Crime is off or its data is missing. Run `!exportbot` in the script once.');
    const view = store.view(interaction.user.id);
    if (view.error) return fail(interaction, view.error);
    for (const l of lobbies.values()) if (l.channelId === interaction.channelId) return fail(interaction, 'A heist is already being planned in this channel.');
    const l = { id: id8(), leader: interaction.user.id, crew: [interaction.user.id], channelId: interaction.channelId, ref: null };
    lobbies.set(l.id, l);
    await interaction.reply({ content: heistText(l), components: [row(button(`heist:join:${l.id}`, 'Join', ButtonStyle.Primary), button(`heist:go:${l.id}`, 'Go', ButtonStyle.Success))], allowedMentions: NO_PINGS });
    const message = await interaction.fetchReply();
    l.ref = { channelId: message.channelId, messageId: message.id };
    timers.set(l.id, setTimeout(() => runHeist(l), 60000));
    return null;
  });

  // Buttons ---------------------------------------------------------------------------
  module.exports.onComponent = async (interaction) => {
    const [kind, a, b] = interaction.customId.split(':');
    if (!['rain', 'gw', 'heist'].includes(kind)) return false;
    const reply = (content) => interaction.reply({ content, flags: EPHEMERAL });
    const linked = store.view(interaction.user.id);
    if (linked.error) {
      await reply(`❌ ${linked.error}`);
      return true;
    }

    if (kind === 'rain') {
      const r = saved.rains[a];
      if (!r || Date.now() > r.endsAt) return (await reply('☔ This rain is over.'), true);
      if (r.owner === interaction.user.id) return (await reply("You can't catch your own rain."), true);
      if (r.claimed.includes(interaction.user.id)) return (await reply('You already caught some.'), true);
      r.claimed.push(interaction.user.id);
      credit(interaction.user.id, Math.floor(r.amount / r.winners));
      persist();
      if (r.claimed.length >= r.winners) {
        await interaction.deferUpdate();
        await endRain(r);
      } else {
        await interaction.update({ content: rainText(r, false), allowedMentions: NO_PINGS });
      }
      return true;
    }

    if (kind === 'gw') {
      const g = saved.giveaways[a];
      if (!g) return (await reply('🎁 This giveaway is over.'), true);
      const index = g.entrants.indexOf(interaction.user.id);
      if (index >= 0) g.entrants.splice(index, 1);
      else g.entrants.push(interaction.user.id);
      persist();
      await interaction.update({ content: giveawayText(g, false), allowedMentions: NO_PINGS });
      return true;
    }

    const l = lobbies.get(b);
    if (!l) return (await reply('🏦 This heist is over.'), true);
    if (a === 'join') {
      if (l.crew.includes(interaction.user.id)) return (await reply("You're already in the crew."), true);
      if (l.crew.length >= MAX_CREW) return (await reply('The crew is full.'), true);
      l.crew.push(interaction.user.id);
      await interaction.update({ content: heistText(l), allowedMentions: NO_PINGS });
      return true;
    }
    if (interaction.user.id !== l.leader) return (await reply('Only the leader can start it early.'), true);
    if (l.crew.length < MIN_CREW) return (await reply(`You need at least ${MIN_CREW} players.`), true);
    await interaction.deferUpdate();
    await runHeist(l);
    return true;
  };

  // Pick up escrowed rains and giveaways after a restart.
  setTimeout(() => {
    for (const r of Object.values(saved.rains)) endRain(r);
    for (const g of Object.values(saved.giveaways)) armGiveaway(g);
  }, 5000).unref();
};

module.exports.setClient = (c) => {
  client = c;
};
