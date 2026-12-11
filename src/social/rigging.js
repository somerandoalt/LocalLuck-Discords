'use strict';
// /host and /rig: the host panel from Discord. Both only work for ADMIN_IDS.
//   /host run   runs any of the script's host commands (!setjackpot, !weekendmult,
//               !taxnow, !setlevel...) and shows what the script answered
//   /rig ...    luck, bypass, forced rolls and script admins. The script keeps the
//               truth and the bot's own games (flip, dice, wheel, cases, stickers)
//               read a copy of it, so a rigged player is rigged in both places.

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');

module.exports = function register({ add, fail }) {
  function trim(text) {
    return text.length > 1900 ? `${text.slice(0, 1890)}…` : text;
  }

  // Runs a host command in the script and replies with its output.
  async function run(interaction, name, args) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!host.scriptOnline()) {
      return interaction.editReply('⚠️ The Roblox script has not contacted the bot in the last few seconds. It must be running with sync on. Trying anyway…').then(() => finish(interaction, name, args, true));
    }
    return finish(interaction, name, args, false);
  }

  async function finish(interaction, name, args, warned) {
    const result = await host.enqueue(name, args);
    const head = `\`!${name}${args.length ? ` ${args.join(' ')}` : ''}\``;
    if (!result.ok) return interaction.editReply(trim(`${warned ? '' : ''}❌ ${head}: ${result.error || 'failed'}`));
    const lines = result.lines.length ? result.lines.join('\n') : '(it ran, nothing was printed)';
    return interaction.editReply(trim(`✅ ${head}\n${lines}`));
  }

  function target(sub) {
    return sub
      .addUserOption((o) => o.setName('user').setDescription('A Discord user'))
      .addIntegerOption((o) => o.setName('roblox_id').setDescription('Or a Roblox user id').setMinValue(1));
  }

  function who(interaction) {
    const user = interaction.options.getUser('user');
    const roblox = interaction.options.getInteger('roblox_id');
    if (user) {
      const id = store.robloxOf(user.id);
      return id ? { id } : { error: `${user.username} has not linked a Roblox account.` };
    }
    return roblox ? { id: roblox } : { error: 'Pick a `user` or give a `roblox_id`.' };
  }

  // /host ------------------------------------------------------------------------
  const hostEntry = add(
    new SlashCommandBuilder()
      .setName('host')
      .setDescription('Run the script\'s host commands (admins only)')
      .setDefaultMemberPermissions(0)
      .addSubcommand((s) =>
        s
          .setName('run')
          .setDescription('Run a host command in the Roblox script')
          .addStringOption((o) => o.setName('command').setDescription('Command name without the !').setRequired(true).setAutocomplete(true))
          .addStringOption((o) => o.setName('args').setDescription('Arguments, like: me 5k  or  all 3')),
      )
      .addSubcommand((s) => s.setName('list').setDescription('List the host commands you can run')),
    async (interaction) => {
      if (!host.isAdmin(interaction.user.id)) return fail(interaction, 'Only the bot admins can use this.');
      const loaded = game.get();
      const sub = interaction.options.getSubcommand();

      if (sub === 'list') {
        if (!loaded || !loaded.HostCommands) return fail(interaction, 'No command list yet. Run `!exportbot` in the script once.');
        return interaction.reply({ content: trim(`🛠️ **Host commands** (${loaded.HostCommands.length})\n${loaded.HostCommands.map((c) => `\`${c}\``).join(' ')}\nUse \`/admin host run command:<name> args:<...>\`. See \`!hosthelp\` in the script for what each takes.`), flags: MessageFlags.Ephemeral });
      }

      const name = interaction.options.getString('command').replace(/^!/, '').trim().toLowerCase();
      const args = (interaction.options.getString('args') || '').split(/\s+/).filter(Boolean);
      if (loaded && loaded.HostCommands && !loaded.HostCommands.includes(name)) return fail(interaction, `Unknown host command \`${name}\`. See \`/admin host list\`.`);
      return run(interaction, name, args);
    },
  );
  hostEntry.autocomplete = async (interaction) => {
    const loaded = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    if (!loaded || !loaded.HostCommands) return interaction.respond([]);
    return interaction.respond(
      loaded.HostCommands.filter((name) => name.includes(typed)).slice(0, 25).map((name) => ({ name, value: name })),
    );
  };

  // /rig -------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('rig')
      .setDescription('Luck, bypass and forced rolls (admins only)')
      .setDefaultMemberPermissions(0)
      .addSubcommand((s) => s.setName('list').setDescription('Who is rigged right now'))
      .addSubcommand((s) =>
        target(s.setName('favor').setDescription('Give luck').addStringOption((o) => o.setName('level').setDescription('1-5 or max (default 2)'))),
      )
      .addSubcommand((s) => target(s.setName('unfavor').setDescription('Remove luck')))
      .addSubcommand((s) => target(s.setName('rig').setDescription('Max luck plus every bypass')))
      .addSubcommand((s) => target(s.setName('unrig').setDescription('Remove luck, bypass and forced rolls')))
      .addSubcommand((s) =>
        target(
          s
            .setName('force')
            .setDescription('Force the next roll')
            .addStringOption((o) =>
              o
                .setName('kind')
                .setDescription('What to force')
                .setRequired(true)
                .addChoices({ name: 'case', value: 'case' }, { name: 'sticker', value: 'sticker' }, { name: 'spin (script only)', value: 'spin' }, { name: 'pull (script only)', value: 'pull' }),
            )
            .addStringOption((o) => o.setName('details').setDescription('Like: rare stattrak butterfly  /  titan holo  /  major').setRequired(true))
            .addStringOption((o) => o.setName('times').setDescription('A number or "always" (default 1)')),
        ),
      )
      .addSubcommand((s) => target(s.setName('unforce').setDescription('Clear forced rolls')))
      .addSubcommand((s) =>
        target(s.setName('bypass').setDescription('Skip limits').addStringOption((o) => o.setName('options').setDescription('spam, maxbet, cooldowns or all (default all)'))),
      )
      .addSubcommand((s) => target(s.setName('unbypass').setDescription('Remove a bypass')))
      .addSubcommand((s) =>
        target(
          s
            .setName('admin')
            .setDescription('Add or remove a script admin (max luck, can use !force)')
            .addStringOption((o) =>
              o.setName('action').setDescription('add or remove').setRequired(true).addChoices({ name: 'add', value: 'add' }, { name: 'remove', value: 'remove' }),
            ),
        ),
      ),
    async (interaction) => {
      if (!host.isAdmin(interaction.user.id)) return fail(interaction, 'Only the bot admins can use this.');
      const sub = interaction.options.getSubcommand();

      if (sub === 'list') {
        const rig = host.current();
        const name = (id) => store.nameOf(id) || id;
        const parts = [];
        for (const [id, level] of Object.entries(rig.favor || {})) parts.push(`🍀 ${name(id)}: ${level >= rig.maxLuck ? 'max luck' : `level ${level}`}`);
        for (const id of Object.keys(rig.admins || {})) parts.push(`👑 ${name(id)}: script admin`);
        for (const [id, entry] of Object.entries(rig.bypass || {})) {
          const bits = ['Spam', 'MaxBet', 'Cooldowns'].filter((key) => entry[key]);
          if (bits.length) parts.push(`⏩ ${name(id)}: bypass ${bits.join(', ')}`);
        }
        for (const [id, entry] of Object.entries(rig.force || {})) {
          for (const [kind, forced] of Object.entries(entry)) {
            const { Left, ...rest } = forced;
            parts.push(`🎯 ${name(id)}: ${kind.toLowerCase()} ${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join(' ')} x${Left < 0 ? 'always' : Left}`);
          }
        }
        return interaction.reply({ content: trim(`🛠️ **Rigging** (as last reported by the script)\n${parts.join('\n') || 'Nobody is rigged.'}`), flags: MessageFlags.Ephemeral });
      }

      const found = who(interaction);
      if (found.error) return fail(interaction, found.error);
      const id = String(found.id);

      if (sub === 'favor') return run(interaction, 'favor', [id, interaction.options.getString('level') || '2']);
      if (sub === 'unfavor') return run(interaction, 'unfavor', [id]);
      if (sub === 'rig') return run(interaction, 'rig', [id]);
      if (sub === 'unrig') return run(interaction, 'unrig', [id]);
      if (sub === 'unforce') return run(interaction, 'unforce', [id]);
      if (sub === 'unbypass') return run(interaction, 'unbypass', [id]);
      if (sub === 'bypass') return run(interaction, 'bypass', [id, ...(interaction.options.getString('options') || '').split(/\s+/).filter(Boolean)]);
      if (sub === 'admin') return run(interaction, 'admin', [interaction.options.getString('action'), id]);
      if (sub === 'force') {
        const words = interaction.options.getString('details').split(/\s+/).filter(Boolean);
        const times = interaction.options.getString('times');
        return run(interaction, 'force', [id, interaction.options.getString('kind'), ...words, ...(times ? [times] : [])]);
      }
      return fail(interaction, 'Unknown rigging command.');
    },
  );
};
