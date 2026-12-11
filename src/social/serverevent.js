'use strict';
// /serverevent: events a server's own staff run for their server, paid from the
// server's budget (see core/serverevents.js). Server admins only.
//   rain      the first players to press Catch share coins from the budget
//   luck      lucky rolls on cases, capsules and pulls for that server's players
//   announce  a message from the bot (no budget; mentions are switched off)
//   budget    what the server can spend, and the last events
//   topup     bot owners add budget to a server

const crypto = require('crypto');
const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const servers = require('../core/servers');
const events = require('../core/serverevents');
const store = require('../core/store');
const host = require('../core/host');

const EPHEMERAL = MessageFlags.Ephemeral;
const NOBODY = { parse: [] };
const L = events.LIMITS;
const num = (n) => Math.round(n).toLocaleString('en-US');
const stamp = (ms, style = 'R') => `<t:${Math.floor(ms / 1000)}:${style}>`;

let client = null;
const timers = new Map();

const button = (id, label, disabled) => new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`sevent:${id}`).setLabel(label).setStyle(ButtonStyle.Success).setDisabled(disabled));

function rainText(rain, ended) {
  const share = Math.floor(rain.amount / rain.winners);
  const names = rain.claimed.map((id) => `<@${id}>`).join(', ');
  return (
    `${ended ? '☔' : '🌧️'} **Server rain** by <@${rain.owner}>: **${num(rain.amount)}** coins from the server budget. Up to ${rain.winners} players get ${num(share)} each.\n` +
    `${ended ? 'It stopped raining.' : `Press **Catch** before it ends ${stamp(rain.endsAt)}. You need to have used the bot in this server for a while.`}\n` +
    `Caught (${rain.claimed.length}/${rain.winners}): ${names || 'nobody yet'}`
  );
}

async function editMessage(rain, payload) {
  if (!client || !rain.ref) return;
  try {
    const channel = await client.channels.fetch(rain.ref.channelId);
    const message = await channel.messages.fetch(rain.ref.messageId);
    await message.edit(payload);
  } catch (error) {
    // The message may be gone.
  }
}

async function endRain(guildId, rain) {
  const rains = events.rainsOf(guildId);
  if (!rains[rain.id]) return;
  delete rains[rain.id];
  clearTimeout(timers.get(rain.id));
  timers.delete(rain.id);
  const share = Math.floor(rain.amount / rain.winners);
  // Unclaimed shares, plus what a person's daily limit kept back.
  const back = rain.amount - share * rain.claimed.length + (rain.cut || 0);
  events.refund(guildId, back);
  events.log(guildId, `Rain of ${num(rain.amount)}: ${rain.claimed.length}/${rain.winners} caught${back > 0 ? `, ${num(back)} went back to the budget` : ''}`, rain.owner);
  events.saveRains();
  await editMessage(rain, { content: `${rainText(rain, true)}${back > 0 ? `\n↩️ ${num(back)} unclaimed coins went back to the server budget.` : ''}`, components: [button(rain.id, 'Catch', true)], allowedMentions: NOBODY });
}

function schedule(guildId, rain) {
  timers.set(rain.id, setTimeout(() => endRain(guildId, rain).catch((error) => console.warn('Ending a server rain failed:', error.message)), Math.max(0, rain.endsAt - Date.now())));
}

// Buttons: Catch.
async function onComponent(interaction) {
  const [kind, id] = interaction.customId.split(':');
  if (kind !== 'sevent') return false;
  const found = events.allRains().find((entry) => entry.rain.id === id);
  const reply = (content) => interaction.reply({ content, flags: EPHEMERAL });
  if (!found || found.rain.endsAt <= Date.now()) {
    await reply('☔ This rain is over.');
    return true;
  }
  const { guildId, rain } = found;
  if (interaction.guildId !== guildId) {
    await reply('This rain belongs to another server.');
    return true;
  }
  if (rain.claimed.includes(interaction.user.id)) {
    await reply('You already caught some.');
    return true;
  }
  if (rain.claimed.length >= rain.winners) {
    await reply('Too slow, it is all caught.');
    return true;
  }
  // Only people who were already playing here, so a fresh account can't farm it.
  const first = servers.firstSeen(guildId, interaction.user.id);
  if (first === null || rain.startedAt - first < L.minAgeMs) {
    await reply(`You need to have used the bot in this server for at least ${Math.round(L.minAgeMs / 60000)} minutes before a rain starts. Try \`/daily\` and catch the next one.`);
    return true;
  }
  const share = Math.floor(rain.amount / rain.winners);
  const left = events.caughtLeft(guildId, interaction.user.id);
  if (left <= 0) {
    await reply(`You reached today's limit of ${num(L.maxPerPersonDay)} coins from server rains. Come back tomorrow (UTC).`);
    return true;
  }
  const pay = Math.min(share, left);
  const outcome = store.edit(interaction.user.id, (data) => {
    data.Balance = (data.Balance || 0) + pay;
  });
  if (outcome.error) {
    await reply(outcome.error);
    return true;
  }
  rain.claimed.push(interaction.user.id);
  // Whatever the limit kept back returns to the budget when the rain ends.
  rain.cut = (rain.cut || 0) + (share - pay);
  events.addCaught(guildId, interaction.user.id, pay);
  events.saveRains();
  await reply(`🌧️ You caught **${num(pay)}** coins!`);
  await editMessage(rain, { content: rainText(rain, false), components: [button(rain.id, 'Catch', false)], allowedMentions: NOBODY });
  if (rain.claimed.length >= rain.winners) await endRain(guildId, rain);
  return true;
}

function start(value) {
  client = value;
  client.once('clientReady', () => {
    // Rains that were open when the bot stopped finish now or on time.
    for (const { guildId, rain } of events.allRains()) schedule(guildId, rain);
  });
}

function register({ add, fail }) {
  add(
    new SlashCommandBuilder()
      .setName('serverevent')
      .setDescription('Server staff: run events for this server from its budget')
      .setDMPermission(false)
      .addSubcommand((s) =>
        s
          .setName('rain')
          .setDescription('Coins the first players to press Catch share')
          .addIntegerOption((o) => o.setName('amount').setDescription('Total coins from the budget').setRequired(true).setMinValue(100))
          .addIntegerOption((o) => o.setName('winners').setDescription('How many can catch (default 5)').setMinValue(1).setMaxValue(25))
          .addIntegerOption((o) => o.setName('seconds').setDescription('How long it lasts (default 90)').setMinValue(30).setMaxValue(300)),
      )
      .addSubcommand((s) =>
        s
          .setName('luck')
          .setDescription('Lucky rolls on cases, capsules and pulls for this server')
          .addIntegerOption((o) => o.setName('level').setDescription(`Luck level (1 to ${L.maxLuck})`).setRequired(true).setMinValue(1).setMaxValue(L.maxLuck))
          .addIntegerOption((o) => o.setName('hours').setDescription(`How long (1 to ${L.maxLuckHours} hours)`).setRequired(true).setMinValue(1).setMaxValue(L.maxLuckHours)),
      )
      .addSubcommand((s) => s.setName('announce').setDescription('Post a message from the bot').addStringOption((o) => o.setName('message').setDescription('What to say').setRequired(true).setMaxLength(500)))
      .addSubcommand((s) => s.setName('budget').setDescription('What this server can spend, and what it did lately'))
      .addSubcommand((s) =>
        s
          .setName('topup')
          .setDescription('Bot owners: add budget to a server')
          .addIntegerOption((o) => o.setName('amount').setDescription('Points to add').setRequired(true).setMinValue(1).setMaxValue(10000000))
          .addStringOption((o) => o.setName('server').setDescription('Server ID (default: this one)')),
      ),
    async (interaction) => {
      if (!interaction.guildId) return fail(interaction, 'Use this in a server.');
      const sub = interaction.options.getSubcommand();
      const guildId = interaction.guildId;

      if (sub === 'topup') {
        if (!host.isOwner(interaction.user.id)) return fail(interaction, 'Only the bot owners can add budget.');
        const target = (interaction.options.getString('server') || guildId).trim();
        if (!/^\d{15,21}$/.test(target)) return fail(interaction, 'That is not a server ID.');
        const total = events.topup(target, interaction.options.getInteger('amount'));
        events.log(target, `Owners added ${num(interaction.options.getInteger('amount'))} budget`, interaction.user.id);
        return interaction.reply({ content: `✅ Budget of server \`${target}\` is now ${num(total)}.`, flags: EPHEMERAL });
      }

      if (!servers.isServerAdmin(interaction)) {
        return fail(interaction, 'Only server admins can use this: people with **Manage Server**, or anyone they promoted with `/serveradmin promote`.');
      }

      if (sub === 'budget') {
        const info = events.budgetOf(guildId);
        const luck = events.luckInfo(guildId);
        const rains = Object.keys(events.rainsOf(guildId)).length;
        const lines = events.historyOf(guildId).slice(0, 5).map((entry) => `${stamp(entry.at)} ${entry.text} (<@${entry.by}>)`);
        return interaction.reply({
          content:
            `💰 **Server budget: ${num(info.budget)}** (it can hold up to ${num(info.cap)})\n` +
            `Grows by about ${num(info.daily)} a day: ${num(L.base)} plus ${num(L.perActive)} for each of the ${info.active} players active in the last 24 hours (at most ${num(L.maxDaily)}).\n` +
            `🌧️ Open rains: ${rains} | 🍀 Luck: ${luck ? `+${luck.level} until ${stamp(luck.endsAt)}` : 'not running'}\n` +
            `Costs: rain = the coins you give out, luck = ${num(L.luckCost)} per level per hour.\n` +
            `${lines.length ? `Lately:\n${lines.join('\n')}` : 'Nothing has been run yet.'}`,
          flags: EPHEMERAL,
          allowedMentions: NOBODY,
        });
      }

      if (sub === 'announce') {
        const wait = events.announced(guildId);
        if (wait) return fail(interaction, `One announcement every ${Math.round(L.announceGapMs / 60000)} minutes. Try again in ${wait}s.`);
        events.log(guildId, 'Announcement', interaction.user.id);
        return interaction.reply({ content: `📣 **Announcement from <@${interaction.user.id}>**\n${interaction.options.getString('message')}`, allowedMentions: NOBODY });
      }

      if (sub === 'luck') {
        const level = interaction.options.getInteger('level');
        const hours = interaction.options.getInteger('hours');
        if (events.luckFor(guildId)) return fail(interaction, 'A luck boost is already running here. Wait until it ends.');
        const cost = L.luckCost * level * hours;
        if (!events.spend(guildId, cost)) return fail(interaction, `A +${level} luck boost for ${hours}h costs ${num(cost)} budget. This server has ${num(events.budgetOf(guildId).budget)}. See \`/serverevent budget\`.`);
        events.startLuck(guildId, level, hours);
        events.log(guildId, `Luck +${level} for ${hours}h (${num(cost)})`, interaction.user.id);
        return interaction.reply({
          content: `🍀 **Server luck boost +${level}** for ${hours} hour${hours === 1 ? '' : 's'} (ends ${stamp(Date.now() + hours * 3600000)}), started by <@${interaction.user.id}>. Cases, capsules, Souvenir packages and pulls opened **in this server** get ${level} extra lucky roll${level === 1 ? '' : 's'}.`,
          allowedMentions: NOBODY,
        });
      }

      // rain
      const winners = interaction.options.getInteger('winners') || 5;
      const amount = interaction.options.getInteger('amount');
      const seconds = interaction.options.getInteger('seconds') || 90;
      if (amount < winners * 10) return fail(interaction, `Use at least ${winners * 10} coins (10 per winner).`);
      if (amount > L.maxPerCatch * winners) return fail(interaction, `One catch can be at most ${num(L.maxPerCatch)} coins, so ${winners} winners can share at most ${num(L.maxPerCatch * winners)}.`);
      if (Object.keys(events.rainsOf(guildId)).length >= 2) return fail(interaction, 'Two rains are open already. Wait for one to end.');
      if (!events.spend(guildId, amount)) return fail(interaction, `A rain of ${num(amount)} needs that much budget. This server has ${num(events.budgetOf(guildId).budget)}. See \`/serverevent budget\`.`);
      const rain = { id: crypto.randomBytes(4).toString('hex'), owner: interaction.user.id, amount, winners, claimed: [], cut: 0, startedAt: Date.now(), endsAt: Date.now() + seconds * 1000, ref: null };
      events.rainsOf(guildId)[rain.id] = rain;
      events.saveRains();
      await interaction.reply({ content: rainText(rain, false), components: [button(rain.id, 'Catch', false)], allowedMentions: NOBODY });
      const message = await interaction.fetchReply();
      rain.ref = { channelId: message.channelId, messageId: message.id };
      events.saveRains();
      schedule(guildId, rain);
      return null;
    },
  );
}

module.exports = register;
module.exports.onComponent = onComponent;
module.exports.start = start;
