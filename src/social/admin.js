'use strict';
// /admin: the bot side of the script's host commands that edit saved player
// data (setbalance, addcoins, reset, free items, daily reset, fake pranks).
// Only Discord ids listed in ADMIN_IDS (.env) can use it, and every reply is
// private to the admin.

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');

const host = require('../core/host');

module.exports = function register({ add, num, fail, itemLabel }) {
  function reply(interaction, text) {
    return interaction.reply({ content: text, flags: MessageFlags.Ephemeral });
  }

  // Adds the "who" options every subcommand shares.
  function withTarget(sub) {
    return sub
      .addUserOption((o) => o.setName('user').setDescription('A Discord user'))
      .addIntegerOption((o) => o.setName('roblox_id').setDescription('Or a Roblox user id (works for people who never used the bot)').setMinValue(1));
  }

  // -> { roblox, label } or { error }
  function resolve(interaction) {
    const user = interaction.options.getUser('user');
    const roblox = interaction.options.getInteger('roblox_id');
    if (user) {
      const id = store.robloxOf(user.id);
      if (!id) return { error: `${user.username} has not linked a Roblox account.` };
      return { roblox: id, label: `${user.username} (${store.nameOf(id) || id})` };
    }
    if (roblox) return { roblox, label: store.nameOf(roblox) || `Roblox ${roblox}` };
    return { error: 'Pick a `user` or give a `roblox_id`.' };
  }

  const builder = new SlashCommandBuilder()
    .setName('admin')
    .setDescription('Admin tools (only for the bot admins)')
    .setDefaultMemberPermissions(0)
    .addSubcommand((s) =>
      withTarget(s.setName('setbalance').setDescription('Set a player\'s balance').addIntegerOption((o) => o.setName('amount').setDescription('New balance').setRequired(true).setMinValue(0))),
    )
    .addSubcommand((s) =>
      withTarget(s.setName('addcoins').setDescription('Add or remove coins (use a negative number to remove)').addIntegerOption((o) => o.setName('amount').setDescription('Coins to add').setRequired(true))),
    )
    .addSubcommand((s) =>
      withTarget(
        s
          .setName('giveskin')
          .setDescription('Give a free skin rolled from a case')
          .addStringOption((o) => o.setName('case').setDescription('Which case to roll it from').setRequired(true).setAutocomplete(true))
          .addIntegerOption((o) => o.setName('count').setDescription('How many').setMinValue(1).setMaxValue(10)),
      ),
    )
    .addSubcommand((s) => withTarget(s.setName('resetdaily').setDescription('Let them claim /daily again')))
    .addSubcommand((s) => withTarget(s.setName('view').setDescription('Show a player\'s saved data')))
    .addSubcommand((s) =>
      withTarget(s.setName('protect').setDescription('Make a player unrobbable by other players (or allow it again)').addBooleanOption((o) => o.setName('on').setDescription('true: can\'t be robbed, false: can be robbed again').setRequired(true))),
    )
    .addSubcommand((s) =>
      withTarget(s.setName('reset').setDescription('Wipe a player\'s saved profile (not while they are in the Roblox server)').addBooleanOption((o) => o.setName('confirm').setDescription('Set to true to confirm').setRequired(true))),
    )
    .addSubcommand((s) =>
      withTarget(
        s
          .setName('fake')
          .setDescription('Prank: show a fake result and change nothing')
          .addStringOption((o) =>
            o
              .setName('kind')
              .setDescription('What to fake')
              .setRequired(true)
              .addChoices(
                { name: 'wipe (balance set to 0)', value: 'wipe' },
                { name: 'fine (lose half your coins)', value: 'fine' },
                { name: 'ban (banned from the bot)', value: 'ban' },
                { name: 'jackpot (won a huge jackpot)', value: 'jackpot' },
              ),
          ),
      ),
    );

  const entry = add(builder, async (interaction) => {
    if (!host.isAdmin(interaction.user.id)) return fail(interaction, 'Only the bot admins can use this. (Add your Discord id to `ADMIN_IDS` in `.env`.)');

    const sub = interaction.options.getSubcommand();
    const who = resolve(interaction);
    if (who.error) return fail(interaction, who.error);

    if (sub === 'setbalance') {
      const amount = interaction.options.getInteger('amount');
      const out = store.editRoblox(who.roblox, (data) => {
        data.Balance = amount;
      });
      return reply(interaction, `✅ ${who.label}'s balance is now ${num(out.data.Balance)}.`);
    }

    if (sub === 'addcoins') {
      const amount = interaction.options.getInteger('amount');
      const out = store.editRoblox(who.roblox, (data) => {
        if ((data.Balance || 0) + amount < 0) return { error: true };
        data.Balance = (data.Balance || 0) + amount;
        return {};
      });
      if (out.result && out.result.error) return fail(interaction, 'That would put the balance below zero.');
      return reply(interaction, `✅ ${who.label}'s balance is now ${num(out.data.Balance)}.`);
    }

    if (sub === 'giveskin') {
      const loaded = game.get();
      if (!loaded) return fail(interaction, 'The case data is not available yet (start the script once, or use `!exportbot`).');
      const found = game.findCase(loaded, interaction.options.getString('case'));
      if (!found) return fail(interaction, 'Unknown case. See `/cases`.');
      const count = interaction.options.getInteger('count') || 1;
      const items = [];
      for (let i = 0; i < count; i += 1) items.push(game.rollCaseItem(loaded, found.def));
      store.editRoblox(who.roblox, (data) => store.addItems(data, items, loaded.MaxInventory));
      return reply(interaction, `🎁 Gave ${who.label}: ${items.map(itemLabel).join(', ')}`);
    }

    if (sub === 'resetdaily') {
      store.editRoblox(who.roblox, (data) => {
        data.DailyClaim = 0;
      });
      return reply(interaction, `✅ ${who.label} can claim /daily again.`);
    }

    if (sub === 'protect') {
      const on = interaction.options.getBoolean('on');
      host.setRobProtected(who.roblox, on);
      return reply(interaction, on ? `🛡️ ${who.label} can't be robbed by other players now.` : `✅ ${who.label} can be robbed again.`);
    }

    if (sub === 'view') {
      const data = store.readPlayer(who.roblox);
      if (!data) return fail(interaction, `${who.label} has no saved data.`);
      const items = (data.Items || []).length;
      const worth = (data.Items || []).reduce((sum, item) => sum + (Number(item.Value) || 0), 0);
      const bank = data.Bank ? `${num(Number(data.Bank.Savings) || 0)} savings, ${num(Number(data.Bank.Debt) || 0)} debt` : 'no bank account';
      return reply(
        interaction,
        `🔎 **${who.label}** (${store.isProfile(who.roblox) ? 'Discord profile' : 'Roblox'} ${who.roblox})\nBalance: ${num(data.Balance || 0)} | Items: ${items} worth ${num(worth)} | ${bank}\nIn the Roblox server right now: ${store.isLocked(who.roblox) ? 'yes' : 'no'}`,
      );
    }

    if (sub === 'reset') {
      if (!interaction.options.getBoolean('confirm')) return fail(interaction, 'Not confirmed, nothing was changed.');
      if (store.isLocked(who.roblox)) return fail(interaction, `${who.label} is in the Roblox server right now. Use \`!reset\` in the script instead, or wait until they leave.`);
      store.writePlayer(who.roblox, { Version: 1, Balance: store.STARTING_BALANCE, Items: [] });
      store.clearPending(who.roblox);
      return reply(interaction, `✅ Reset ${who.label}.`);
    }

    if (sub === 'fake') {
      const kind = interaction.options.getString('kind');
      const lines = {
        wipe: `✅ ${who.label}'s balance is now 0.`,
        fine: `✅ ${who.label} was fined half their coins.`,
        ban: `✅ ${who.label} was banned from the bot.`,
        jackpot: `🎰 ${who.label} won the jackpot!`,
      };
      // Public, so the "victim" sees it, but nothing is changed.
      return interaction.reply(lines[kind] || '✅ Done.');
    }

    return fail(interaction, 'Unknown admin command.');
  });

  entry.autocomplete = async (interaction) => {
    const loaded = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    if (!loaded) return interaction.respond([]);
    const choices = loaded.CaseOrder.filter((key) => key.includes(typed) || loaded.Cases[key].Name.toLowerCase().includes(typed))
      .slice(0, 25)
      .map((key) => ({ name: loaded.Cases[key].Name.slice(0, 100), value: key }));
    return interaction.respond(choices);
  };
};
