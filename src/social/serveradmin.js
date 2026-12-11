'use strict';
// /serveradmin: what a server's own staff can do. Everything here only affects
// the server it is used in. Coins, items and rigging stay with the bot's admins.

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const servers = require('../core/servers');
const host = require('../core/host');

const EPHEMERAL = MessageFlags.Ephemeral;
const NOBODY = { parse: [] };
const stamp = (ms) => `<t:${Math.floor(ms / 1000)}:d>`;

module.exports = function register({ add, fail }) {
  const user = (o, text) => o.setName('user').setDescription(text).setRequired(true);
  add(
    new SlashCommandBuilder()
      .setName('serveradmin')
      .setDescription('Server staff: block people from the bot here and manage who can')
      .setDMPermission(false)
      .addSubcommand((s) =>
        s
          .setName('block')
          .setDescription('Stop someone from using the bot in this server')
          .addUserOption((o) => user(o, 'Who to block'))
          .addStringOption((o) => o.setName('reason').setDescription('Why (only staff see it)').setMaxLength(200)),
      )
      .addSubcommand((s) => s.setName('unblock').setDescription('Let someone use the bot here again').addUserOption((o) => user(o, 'Who to unblock')))
      .addSubcommand((s) => s.setName('blocked').setDescription('Who is blocked in this server'))
      .addSubcommand((s) => s.setName('promote').setDescription('Make someone a server admin (Manage Server only)').addUserOption((o) => user(o, 'Who to promote')))
      .addSubcommand((s) => s.setName('demote').setDescription('Remove a server admin (Manage Server only)').addUserOption((o) => user(o, 'Who to demote')))
      .addSubcommand((s) => s.setName('team').setDescription('Who can use these commands here')),
    async (interaction) => {
      if (!interaction.guildId) return fail(interaction, 'Use this in a server.');
      if (!servers.isServerAdmin(interaction)) {
        return fail(interaction, 'Only server admins can use this: people with **Manage Server**, or anyone they promoted with `/serveradmin promote`.');
      }
      const sub = interaction.options.getSubcommand();
      const reply = (content) => interaction.reply({ content, flags: EPHEMERAL, allowedMentions: NOBODY });
      const guildId = interaction.guildId;

      if (sub === 'blocked') {
        const list = servers.blockedList(guildId);
        const lines = list.slice(0, 25).map((entry) => `<@${entry.id}> since ${stamp(entry.at)} by <@${entry.by}>${entry.reason ? `: ${entry.reason}` : ''}`);
        return reply(`🚫 **Blocked here** (${list.length})\n${lines.join('\n') || 'Nobody.'}${list.length > 25 ? `\n+${list.length - 25} more` : ''}`);
      }

      if (sub === 'team') {
        const mentions = servers.adminsOf(guildId).map((id) => `<@${id}>`);
        return reply(`🛠️ **Server admins**\nAnyone with Manage Server or Administrator, plus: ${mentions.join(', ') || 'nobody promoted yet'}\nThey can block and unblock people here and see the server leaderboard. They cannot change coins, items or rigging.`);
      }

      const target = interaction.options.getUser('user');
      const member = interaction.options.getMember('user');
      if (target.bot) return fail(interaction, "Bots can't be used for this.");

      if (sub === 'promote' || sub === 'demote') {
        if (!servers.canPromote(interaction)) return fail(interaction, 'Only people with **Manage Server** can promote or demote server admins.');
        if (sub === 'promote') {
          if (host.isAdmin(target.id) || (member && member.permissions && servers.manages({ memberPermissions: member.permissions }))) {
            return fail(interaction, 'They are server staff already.');
          }
          return reply(servers.setServerAdmin(guildId, target.id, true) ? `✅ <@${target.id}> is now a server admin here.` : `<@${target.id}> already is one.`);
        }
        return reply(servers.setServerAdmin(guildId, target.id, false) ? `✅ <@${target.id}> is no longer a server admin.` : `<@${target.id}> was not a promoted admin.`);
      }

      if (sub === 'unblock') return reply(servers.unblock(guildId, target.id) ? `✅ <@${target.id}> can use the bot here again.` : `<@${target.id}> was not blocked.`);

      // block
      if (target.id === interaction.user.id) return fail(interaction, "You can't block yourself.");
      const staff = host.isAdmin(target.id) || (member && member.permissions && servers.manages({ memberPermissions: member.permissions })) || servers.adminsOf(guildId).includes(target.id);
      if (staff) return fail(interaction, "You can't block server staff or the bot's admins. Demote them first if they are promoted admins.");
      const reason = interaction.options.getString('reason') || '';
      return reply(
        servers.block(guildId, target.id, interaction.user.id, reason)
          ? `🚫 <@${target.id}> can no longer use the bot in this server. Their coins and items are untouched, and the bot still works for them elsewhere. Undo with \`/serveradmin unblock\`.`
          : `<@${target.id}> is blocked already.`,
      );
    },
  );
};
