'use strict';
// Small script commands: /fav (the script's !fav, !unfav and !favs) and
// /pattern (!pattern and !patterns). Favourites are skipped by /sell all.

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');

module.exports = function register({ add, num, fail, itemLabel }) {
  const find = (items, token) => {
    const query = String(token).trim().toLowerCase().replace(/^#/, '');
    if (!query) return null;
    if (/^\d+$/.test(query)) return items.find((item) => item.Id === Number(query)) || null;
    return items.find((item) => `${item.CustomName || ''} ${item.Name}`.toLowerCase().includes(query)) || null;
  };

  const complete = async (interaction) => {
    const found = store.view(interaction.user.id);
    if (found.error) return interaction.respond([]);
    const typed = String(interaction.options.getFocused() || '').split(/[,\s]+/).pop().toLowerCase();
    return interaction.respond(
      (found.data.Items || [])
        .filter((item) => `#${item.Id} ${item.CustomName || ''} ${item.Name}`.toLowerCase().includes(typed))
        .sort((a, b) => (b.Value || 0) - (a.Value || 0))
        .slice(0, 25)
        .map((item) => ({ name: `#${item.Id} ${itemLabel(item)} (${num(item.Value || 0)})`.slice(0, 100), value: String(item.Id) })),
    );
  };

  // /fav ---------------------------------------------------------------------------
  const favEntry = add(
    new SlashCommandBuilder()
      .setName('fav')
      .setDescription('Protect items from /sell all (leave empty to list your favourites)')
      .addStringOption((o) => o.setName('items').setDescription('Item ids or names, separated by commas or spaces').setAutocomplete(true))
      .addBooleanOption((o) => o.setName('remove').setDescription('Take them off your favourites instead')),
    async (interaction) => {
      const text = interaction.options.getString('items');
      const makeFavorite = interaction.options.getBoolean('remove') !== true;
      if (!text) {
        const found = store.view(interaction.user.id);
        if (found.error) return fail(interaction, found.error);
        const favourites = (found.data.Items || []).filter((item) => item.Favorite).sort((a, b) => b.Value - a.Value || a.Id - b.Id);
        if (favourites.length === 0) return interaction.reply({ content: '⭐ No favourites yet. Use `/items fav items:<id>` to protect an item from `/sell all`.', flags: MessageFlags.Ephemeral });
        const lines = favourites.slice(0, 25).map((item) => `\`${item.Id}\` ${itemLabel(item)} — ${num(item.Value)}`);
        return interaction.reply({ content: `⭐ **Favourites** (${favourites.length})\n${lines.join('\n')}`, flags: MessageFlags.Ephemeral });
      }
      const outcome = store.edit(interaction.user.id, (data) => {
        const items = data.Items || [];
        const chosen = new Set();
        for (const token of text.split(/[,\s]+/).filter(Boolean)) {
          const item = find(items, token);
          if (item) chosen.add(item);
        }
        if (chosen.size === 0) return { error: 'No matching items. Check `/inv` for ids.' };
        let changed = 0;
        for (const item of chosen) {
          if ((item.Favorite === true) !== makeFavorite) {
            if (makeFavorite) item.Favorite = true;
            else delete item.Favorite;
            changed += 1;
          }
        }
        if (changed === 0) return { text: makeFavorite ? '⭐ Those are already favourites.' : "⭐ Those aren't favourites." };
        return { text: makeFavorite ? `⭐ Favourited ${changed} item${changed === 1 ? '' : 's'}. They are safe from \`/sell all\`.` : `⭐ Removed ${changed} item${changed === 1 ? '' : 's'} from favourites.` };
      });
      if (outcome.error) return fail(interaction, outcome.error);
      if (outcome.result.error) return fail(interaction, outcome.result.error);
      return interaction.reply({ content: outcome.result.text, flags: MessageFlags.Ephemeral });
    },
  );
  favEntry.autocomplete = complete;

  // /pattern -----------------------------------------------------------------------
  const patternEntry = add(
    new SlashCommandBuilder()
      .setName('pattern')
      .setDescription('Paint seed and tier of a skin, your best pattern skins, or every pattern finish')
      .addStringOption((o) => o.setName('item').setDescription('Item id or name').setAutocomplete(true))
      .addBooleanOption((o) => o.setName('tiers').setDescription('List every pattern finish with its tiers')),
    async (interaction) => {
      const loaded = game.get();
      if (!loaded || !loaded.Patterns) return fail(interaction, 'The pattern data is not available yet. Run `!exportbot` in the script.');
      if (interaction.options.getBoolean('tiers')) {
        const max = (loaded.Patterns.SeedMax || 1000) + 1;
        const lines = loaded.Patterns.Finishes.map((finish) => {
          const parts = finish.Tiers.map((tier) => `${tier.Emoji || ''} ${tier.Name}${typeof tier.Share === 'number' ? ` ${(tier.Share * 100).toFixed(1)}%` : ''} (x${Number(Number(tier.Mult).toFixed(2))})`);
          return `🎨 **${finish.Names[0]}**: ${parts.join(' | ')}`;
        });
        return interaction.reply(`🎨 Pattern skins roll a paint seed from 0 to ${num(max - 1)}. The seed sets the pattern tier and the value:\n${lines.join('\n')}`.slice(0, 1990));
      }
      const found = store.view(interaction.user.id);
      if (found.error) return fail(interaction, found.error);
      const items = found.data.Items || [];
      const query = interaction.options.getString('item');
      if (query) {
        const item = find(items, query);
        if (!item) return fail(interaction, 'No item like that. See `/inv`.');
        const info = game.patternOf(loaded, item);
        if (!info) return interaction.reply({ content: `🎨 #${item.Id} has no paint seed. Only skins with a pattern finish do (see \`/items pattern tiers:true\`).`, flags: MessageFlags.Ephemeral });
        return interaction.reply(`🎨 #${item.Id} ${item.Name} | ${info.Emoji || ''} ${game.patternLabel(loaded, item)} | Seed ${info.Seed} of ${loaded.Patterns.SeedMax} | Value x${Number(info.Mult.toFixed(2))}`);
      }
      const patterned = items.filter((item) => game.patternOf(loaded, item)).sort((a, b) => b.Value - a.Value || a.Id - b.Id);
      if (patterned.length === 0) return interaction.reply({ content: '🎨 You have no pattern skins yet. See `/items pattern tiers:true` for the finishes that roll a seed.', flags: MessageFlags.Ephemeral });
      const lines = patterned.slice(0, 10).map((item) => `\`${item.Id}\` ${item.Name} — ${game.patternLabel(loaded, item)} (${num(item.Value)})`);
      return interaction.reply({ content: `🎨 **Your pattern skins** (${patterned.length})\n${lines.join('\n')}`, flags: MessageFlags.Ephemeral });
    },
  );
  patternEntry.autocomplete = complete;
};
