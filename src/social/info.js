'use strict';
// /info: the script's !currentodds, !results, !log (!changelog, !updates) and
// !who in one command. Slot payouts, odds and the changelog come from botdata.json.

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const game = require('../core/gamedata');
const shared = require('../core/shared');

module.exports = function register({ add, num, fail }) {
  add(
    new SlashCommandBuilder()
      .setName('info')
      .setDescription('Spin odds, spin payouts, the update log, or who is gambling')
      .addStringOption((o) =>
        o.setName('topic').setDescription('What to show').setRequired(true).addChoices(
          { name: 'Current odds (spin)', value: 'odds' },
          { name: 'Payouts (spin)', value: 'payouts' },
          { name: 'Update log', value: 'changelog' },
          { name: 'Who is gambling', value: 'who' },
        ),
      )
      .addIntegerOption((o) => o.setName('update').setDescription('For the update log: an update number (default: newest)').setMinValue(1)),
    async (interaction) => {
      const topic = interaction.options.getString('topic');
      const loaded = game.get();
      if (topic === 'who') {
        return interaction.reply({
          content: `🎲 Discord has no one-gambler-at-a-time lock, so anyone can play. ${shared.standalone() ? 'The Roblox script is offline right now.' : 'The Roblox script is online (its own gambling turn only applies in Roblox chat).'}`,
          flags: MessageFlags.Ephemeral,
        });
      }
      if (!loaded) return fail(interaction, 'The game data is not available yet. Run `!exportbot` in the script.');

      if (topic === 'odds' || topic === 'payouts') {
        const results = Array.isArray(loaded.Results) ? loaded.Results : [];
        if (results.length === 0) return fail(interaction, 'The spin data is not available yet. Run `!exportbot` in the script.');
        if (topic === 'payouts') {
          const parts = results.filter((r) => (r.Payout || 0) > 0).map((r) => `${r.Name} ${num(r.Payout)}`);
          return interaction.reply(`🎰 **Payouts:** ${parts.join(' | ')}`);
        }
        const total = results.reduce((sum, r) => sum + (r.Weight > 0 ? r.Weight : 0), 0);
        if (total <= 0) return fail(interaction, 'No valid odds are configured.');
        let jackpot = 0;
        let win = 0;
        let lose = 0;
        for (const r of results) {
          if (!(r.Weight > 0)) continue;
          const share = (r.Weight / total) * 100;
          const name = String(r.Name).toLowerCase().replace(/[^a-z ]/g, '').trim();
          if (name === 'jackpot') jackpot += share;
          else if (name.includes('win')) win += share;
          else lose += share;
        }
        return interaction.reply(`📊 **Odds** — Major Win: ${jackpot.toFixed(2)}% | Win: ${win.toFixed(2)}% | Lose: ${lose.toFixed(2)}%`);
      }

      const entries = Array.isArray(loaded.Changelog) ? loaded.Changelog : [];
      if (entries.length === 0) return interaction.reply({ content: '📜 No updates listed yet. Run `!exportbot` in the script.', flags: MessageFlags.Ephemeral });
      const total = entries.length;
      const number = interaction.options.getInteger('update');
      if (!number) {
        // Newest first; the numbers count up so the newest is the highest.
        const titles = entries.slice(0, 15).map((entry, index) => `${total - index} ${entry.Title}`);
        const newest = entries[0];
        return interaction.reply(`📜 **Update ${total}, ${newest.Title}**\n${(newest.Notes || []).map((note) => `• ${note}`).join('\n')}\n\nOlder: ${titles.slice(1).join(' | ')}\nSee one with \`/games info topic:changelog update:<number>\`.`.slice(0, 1990));
      }
      const index = total - number;
      if (index < 0 || index >= total) return fail(interaction, `There are updates 1 to ${total}.`);
      const entry = entries[index];
      return interaction.reply(`📜 **Update ${number}, ${entry.Title}**\n${(entry.Notes || []).map((note) => `• ${note}`).join('\n')}`.slice(0, 1990));
    },
  );
};
