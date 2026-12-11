'use strict';
// Stash: buy cases and sticker capsules now, open them later. They are kept in
// the player's own saved list (not in inventory slots), the same `Stash` record
// the script uses. Open them with `/case stash:true` and `/sticker stash:true`.

const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');

const DEFAULTS = { MaxBuy: 25, MaxTotal: 500 };

module.exports = function register({ add, num, onCooldown, fail }) {
  const settings = () => {
    const loaded = game.get();
    return { ...DEFAULTS, ...((loaded && loaded.Stash) || {}) };
  };

  const total = (stash) => [...Object.values(stash.Cases || {}), ...Object.values(stash.Capsules || {})].reduce((sum, n) => sum + n, 0);

  function data(interaction) {
    const loaded = game.get();
    if (!loaded) {
      fail(interaction, 'The case data is not available yet. Start the Roblox script with sync on once, or use `!exportbot` there.');
      return null;
    }
    return loaded;
  }

  function buyCommand(name, description, kind) {
    const isCase = kind === 'Cases';
    const entry = add(
      new SlashCommandBuilder()
        .setName(name)
        .setDescription(description)
        .addStringOption((o) => o.setName(isCase ? 'case' : 'capsule').setDescription(isCase ? 'Which case' : 'Which capsule').setRequired(true).setAutocomplete(true))
        .addIntegerOption((o) => o.setName('count').setDescription('How many (default 1)').setMinValue(1).setMaxValue(25)),
      async (interaction) => {
        const loaded = data(interaction);
        if (!loaded) return null;
        const S = settings();
        const query = interaction.options.getString(isCase ? 'case' : 'capsule');
        const found = isCase ? game.findCase(loaded, query) : game.findCapsule(loaded, query);
        if (!found) return fail(interaction, isCase ? 'Unknown case. See `/cases`.' : 'Unknown capsule. See `/sticker`.');
        const count = interaction.options.getInteger('count') || 1;
        // Seasons and limited stock apply when buying, like the script.
        const seasons = require('./seasons');
        const season = seasons.seasonBlock(loaded, isCase ? 'Case' : 'Capsule', found.key, found.def);
        if (season) return fail(interaction, season);
        const limited = isCase && seasons.isLimited(loaded, found.key, found.def);
        if (limited && !require('../core/shared').standalone()) return fail(interaction, `${found.def.Name} has limited stock, and the Roblox script is managing it right now. Open it here with \`/case\` instead.`);
        if (limited) {
          const blocked = seasons.caseBlock(loaded, found.key, found.def, count);
          if (blocked) return fail(interaction, blocked);
        }
        if (count > S.MaxBuy) return fail(interaction, `You can buy at most ${S.MaxBuy} at once.`);
        const wait = onCooldown(interaction.user.id, 'stash');
        if (wait) return fail(interaction, `Please wait ${wait}s.`);

        const cost = found.def.Price * count;
        const out = store.edit(interaction.user.id, (player) => {
          player.Stash = player.Stash || { Cases: {}, Capsules: {} };
          player.Stash.Cases = player.Stash.Cases || {};
          player.Stash.Capsules = player.Stash.Capsules || {};
          if (total(player.Stash) + count > S.MaxTotal) return { error: `Your stash holds up to ${S.MaxTotal} cases and capsules (you have ${total(player.Stash)}).` };
          if (cost > player.Balance) return { error: `${count}x ${found.def.Name} costs ${num(cost)} coins. You have ${num(player.Balance)}.` };
          player.Balance -= cost;
          player.Stash[kind][found.key] = (player.Stash[kind][found.key] || 0) + count;
          return { held: player.Stash[kind][found.key] };
        });
        if (out.error) return fail(interaction, out.error);
        if (out.result.error) return fail(interaction, out.result.error);
        const stockNote = limited ? seasons.consume(loaded, found.key, found.def, count) : '';
        return interaction.reply(`🎁 ${interaction.user} bought ${count}x ${found.def.Name} for ${num(cost)} coins and stashed ${count === 1 ? 'it' : 'them'}. Now holding ${out.result.held}. Open ${count === 1 ? 'it' : 'them'} with \`/${isCase ? 'case' : 'sticker'} stash:true\`.${stockNote}`);
      },
    );
    entry.autocomplete = async (interaction) => {
      const loaded = game.get();
      const typed = String(interaction.options.getFocused() || '').toLowerCase();
      if (!loaded) return interaction.respond([]);
      const keys = isCase ? loaded.CaseOrder : loaded.Stickers.Order;
      const defs = isCase ? loaded.Cases : loaded.Stickers.Capsules;
      return interaction.respond(
        keys
          .filter((key) => key.includes(typed) || defs[key].Name.toLowerCase().includes(typed))
          .slice(0, 25)
          .map((key) => ({ name: `${defs[key].Name} (${num(defs[key].Price)})`.slice(0, 100), value: key })),
      );
    };
  }

  buyCommand('buycase', 'Buy cases and keep them unopened in your stash', 'Cases');
  buyCommand('buysticker', 'Buy sticker capsules and keep them unopened in your stash', 'Capsules');

  add(new SlashCommandBuilder().setName('stash').setDescription('The cases and capsules you are holding'), async (interaction) => {
    const loaded = data(interaction);
    if (!loaded) return null;
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const stash = found.data.Stash || { Cases: {}, Capsules: {} };
    const parts = [];
    for (const key of loaded.CaseOrder) if (stash.Cases && stash.Cases[key] > 0) parts.push(`📦 ${loaded.Cases[key].Name} x${stash.Cases[key]}`);
    for (const key of loaded.Stickers.Order) if (stash.Capsules && stash.Capsules[key] > 0) parts.push(`🏷️ ${loaded.Stickers.Capsules[key].Name} x${stash.Capsules[key]}`);
    if (parts.length === 0) return interaction.reply({ content: '🎁 Your stash is empty. Buy with `/store buycase` or `/store buysticker`.', flags: 64 });
    return interaction.reply({ content: `🎁 **Your stash** (${total(stash)}/${settings().MaxTotal})\n${parts.join('\n')}\nOpen them with \`/case stash:true\` and \`/sticker stash:true\`.`, flags: 64 });
  });
};
