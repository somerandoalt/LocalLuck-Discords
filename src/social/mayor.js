'use strict';
// /mayor: see the current mayor and their perks, the candidates for the next
// term, vote, and the past mayors. The election itself is in core/mayor.js.

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const mayors = require('../core/mayor');
const shared = require('../core/shared');

module.exports = function register({ add, fail }) {
  const left = (endsAt) => shared.duration(endsAt - Date.now() / 1000);
  const line = (key) => {
    const m = mayors.MAYORS[key];
    return `${m.emoji} **${m.name}** — "${m.slogan}"\n${m.perks.map((perk) => `   • ${perk}`).join('\n')}`;
  };

  const entry = add(
    new SlashCommandBuilder()
      .setName('mayor')
      .setDescription('The mayor, the election and voting')
      .addStringOption((o) =>
        o.setName('action').setDescription('What to do (default: show the mayor)').addChoices(
          { name: 'Show the mayor and the election', value: 'info' },
          { name: 'Candidates for the next term', value: 'candidates' },
          { name: 'Vote for a candidate', value: 'vote' },
          { name: 'Past mayors', value: 'history' },
        ),
      )
      .addStringOption((o) => o.setName('candidate').setDescription('For voting: who to vote for').setAutocomplete(true)),
    async (interaction) => {
      const action = interaction.options.getString('action') || 'info';
      const current = mayors.mayor();
      const election = mayors.election();

      if (action === 'history') {
        const past = mayors.history();
        if (past.length === 0) return interaction.reply({ content: '🗳️ No mayor has finished a term yet.', flags: MessageFlags.Ephemeral });
        return interaction.reply(`🗳️ **Past mayors** (newest first)\n${past.map((p) => `${mayors.MAYORS[p.mayor].emoji} ${mayors.MAYORS[p.mayor].name}`).join('\n')}`);
      }

      if (action === 'vote') {
        const key = interaction.options.getString('candidate');
        if (!key) return fail(interaction, 'Pick a `candidate` to vote for. See `/mayor action:candidates`.');
        const result = mayors.vote(interaction.user.id, key);
        if (result.error) return fail(interaction, result.error);
        const m = mayors.MAYORS[key];
        return interaction.reply({ content: `🗳️ ${result.changed ? 'You changed your vote to' : 'You voted for'} ${m.emoji} **${m.name}**. The winner takes office in ${left(election.endsAt)}.`, flags: MessageFlags.Ephemeral });
      }

      const total = Object.values(election.counts).reduce((sum, n) => sum + n, 0);
      const mine = election.votes[interaction.user.id];
      const board = election.candidates
        .slice()
        .sort((a, b) => election.counts[b] - election.counts[a])
        .map((key) => `${mayors.MAYORS[key].emoji} ${mayors.MAYORS[key].name}: ${election.counts[key]} vote${election.counts[key] === 1 ? '' : 's'}${mine === key ? ' ← your vote' : ''}`);

      if (action === 'candidates') {
        return interaction.reply(`🗳️ **Candidates for the next mayor** (voting ends in ${left(election.endsAt)}, ${total} vote${total === 1 ? '' : 's'} so far)\n${election.candidates.map(line).join('\n\n')}\n\nVote with \`/mayor action:vote candidate:<name>\`.`);
      }

      return interaction.reply(
        `🏛️ **Current mayor: ${line(current.key)}**\nTerm ends in ${left(current.endsAt)}. Perks are smaller than the random events and stack with them.\n\n` +
          `🗳️ **Election for the next term** (${total} vote${total === 1 ? '' : 's'})\n${board.join('\n')}\nVote with \`/mayor action:vote\`.`,
      );
    },
  );

  entry.autocomplete = async (interaction) => {
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(
      mayors
        .election()
        .candidates.filter((key) => key.includes(typed) || mayors.MAYORS[key].name.toLowerCase().includes(typed))
        .map((key) => ({ name: `${mayors.MAYORS[key].name}`.slice(0, 100), value: key })),
    );
  };
};
