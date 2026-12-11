'use strict';
// /setup: server owners choose where the live boards go (one channel, several,
// or new channels the bot makes). Also the welcome message when the bot joins a
// server, and /botadmin, which lets the bot's owners add admins by ping or ID.

const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits, PermissionsBitField, ChannelType } = require('discord.js');
const channels = require('../core/channels');
const host = require('../core/host');

const EPHEMERAL = MessageFlags.Ephemeral;
const P = PermissionFlagsBits;
// What the bot needs in a board channel.
const NEEDED = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory];
const MAYOR_NEEDS = [P.AddReactions, P.ManageMessages];

const BOARDS = {
  tutorial: { label: 'Tutorial', channel: 'how-to-play', about: 'A simple guide for new players' },
  events: { label: 'Events', channel: 'events', about: 'Weekend, boosts and host events' },
  seasons: { label: 'Seasons and shop', channel: 'seasons', about: 'Seasons, limited stock and the daily sticker sale' },
  mayor: { label: 'Mayor voting', channel: 'mayor-voting', about: 'Vote for the mayor with reactions' },
  updates: { label: 'Updates', channel: 'updates', about: 'What is new' },
  suggestions: { label: 'Suggestions', channel: 'suggestions', about: 'Send ideas and bug reports' },
};

let clientId = null;
const inviteLink = () => {
  const permissions = new PermissionsBitField([...NEEDED, ...MAYOR_NEEDS, P.AttachFiles, P.ManageChannels]).bitfield;
  return `https://discord.com/oauth2/authorize?client_id=${clientId}&scope=bot%20applications.commands&permissions=${permissions}`;
};

const HELP =
  'A server manager can set up the live channels:\n' +
  '• `/setup action:create channels` makes them all for you\n' +
  '• `/setup action:one channel channel:#your-channel` puts everything in one\n' +
  '• `/setup action:choose channels` picks them one by one\n' +
  'Everything else works right away. Try `/daily`, `/case` and `/help`.';

// Permission names the bot lacks in a channel.
function missing(channel, me, board) {
  const wanted = board === 'mayor' ? [...NEEDED, ...MAYOR_NEEDS] : NEEDED;
  const has = channel.permissionsFor(me);
  return has ? new PermissionsBitField(wanted.filter((flag) => !has.has(flag))).toArray() : ['ViewChannel'];
}

async function createChannels(guild, me) {
  const current = channels.serverChannels(guild.id);
  const chosen = {};
  let category = null;
  for (const [board, def] of Object.entries(BOARDS)) {
    if (current[board] && (await guild.channels.fetch(current[board]).catch(() => null))) continue;
    if (!category) category = await guild.channels.create({ name: 'Local Luck', type: ChannelType.GuildCategory });
    // Only the bot writes in these; everyone can read, react and press buttons.
    const made = await guild.channels.create({
      name: def.channel,
      type: ChannelType.GuildText,
      parent: category.id,
      topic: def.about,
      permissionOverwrites: [
        { id: me.id, allow: [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory, P.AddReactions] },
        { id: guild.roles.everyone.id, deny: [P.SendMessages] },
      ],
    });
    chosen[board] = made.id;
  }
  return chosen;
}

const showBoards = (guild) => {
  const current = channels.serverChannels(guild.id);
  return Object.entries(BOARDS)
    .map(([board, def]) => {
      // The home server also has the built-in channels.
      const spot = channels.targets(board).find((entry) => entry.home && guild.channels.cache.has(entry.id));
      const id = current[board] || (spot && spot.id);
      return `**${def.label}**: ${id ? `<#${id}>` : 'off'}`;
    })
    .join('\n');
};

async function apply(guildId, choices) {
  await channels.setServer(guildId, choices);
  // The choice is saved; posting happens in the background and logs its own problems.
  try {
    require('./boards').refresh();
    await require('./suggest').postPanels();
  } catch (error) {
    console.warn('Setup: could not post a board:', error.message);
  }
}

// Any failure is shown to the server owner with its reason (and logged).
async function runSetup(interaction, fail) {
  try {
    return await setupInner(interaction, fail);
  } catch (error) {
    console.error('/setup failed:', error);
    if (error && error.code === 10004) error.message = "I'm not a member of this server. Re-invite me with /setup action:invite link";
    const content = `❌ Setup failed: ${error.message}
Check that I have the permissions listed in \`/setup action:invite link\`, then try again.`;
    if (interaction.deferred || interaction.replied) return interaction.editReply(content).catch(() => {});
    return interaction.reply({ content, flags: EPHEMERAL }).catch(() => {});
  }
}

async function setupInner(interaction, fail) {
  if (!interaction.guildId) return fail(interaction, 'Use this in a server.');
  const action = interaction.options.getString('action') || 'show';
  const manager = interaction.memberPermissions && interaction.memberPermissions.has(P.ManageGuild);
  if (!manager && !host.isOwner(interaction.user.id)) return fail(interaction, 'You need the **Manage Server** permission to set up the bot.');
  // The commands can be used where only the "applications.commands" part of the
  // invite was approved. Then the bot is not a member and can do nothing here.
  if (action !== 'invite' && !interaction.guild) {
    return interaction.reply({ content: `⚠️ I'm not a member of this server yet, only my commands are. Add me with this link (it includes the **bot** part), then run \`/setup\` again:
${inviteLink()}`, flags: EPHEMERAL });
  }
  if (action === 'invite') return interaction.reply({ content: `🔗 Add the bot to a server: ${inviteLink()}`, flags: EPHEMERAL });

  // index.js may already have deferred a slow command; never defer twice.
  if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ flags: EPHEMERAL }).catch(() => {});
  const guild = interaction.guild || (await interaction.client.guilds.fetch(interaction.guildId));
  const me = await guild.members.fetchMe();
  const picked = {};
  for (const board of Object.keys(BOARDS)) {
    const channel = interaction.options.getChannel(board);
    if (channel) picked[board] = channel.id;
  }
  let choices = {};

  if (action === 'create') {
    if (!me.permissions.has(P.ManageChannels)) return interaction.editReply('❌ I need the **Manage Channels** permission to create channels. Give it to my role, or use "one channel" or "choose channels".');
    try {
      choices = await createChannels(guild, me);
    } catch (error) {
      return interaction.editReply(`❌ Could not create the channels: ${error.message}`);
    }
  } else if (action === 'one') {
    const channel = interaction.options.getChannel('channel') || interaction.channel;
    if (!channel) return interaction.editReply('❌ Pick a `channel`.');
    choices = Object.fromEntries(Object.keys(BOARDS).map((board) => [board, channel.id]));
  } else if (action === 'choose') {
    if (Object.keys(picked).length === 0) return interaction.editReply('❌ Fill in at least one of the board options, like `events:#channel`.');
    choices = picked;
  } else if (action === 'updates') {
    // Into the chosen channel, else this server's updates channel, else here.
    const own = channels.serverChannels(guild.id).updates;
    const home = channels.targets('updates').find((entry) => entry.home && guild.channels.cache.has(entry.id));
    const id = (interaction.options.getChannel('channel') || {}).id || own || (home && home.id) || interaction.channelId;
    const target = await guild.channels.fetch(id).catch(() => null);
    if (!target || !target.isTextBased()) return interaction.editReply('❌ I can\'t post in that channel.');
    const lacks = missing(target, me, 'updates');
    if (lacks.length) return interaction.editReply(`❌ I'm missing permissions in <#${target.id}>: ${lacks.join(', ')}`);
    const count = await require('./updates').postAll(target);
    return interaction.editReply(count ? `✅ Posted all ${count} updates, oldest first, in <#${target.id}>.` : '❌ The update list is not available yet. Start the Roblox script once, or use `!exportbot`.');
  } else if (action === 'off') {
    const names = Object.keys(picked).length ? Object.keys(picked) : Object.keys(BOARDS);
    await apply(guild.id, Object.fromEntries(names.map((board) => [board, null])));
    return interaction.editReply(`✅ Turned off: ${names.map((board) => BOARDS[board].label).join(', ')}. Old messages stay until you delete them.`);
  } else {
    return interaction.editReply(`⚙️ **Setup**\n${showBoards(guild)}\n\n${HELP}`);
  }

  // Check permissions first, so nothing is half set up.
  const problems = [];
  for (const [board, id] of Object.entries(choices)) {
    const channel = await guild.channels.fetch(id).catch(() => null);
    if (!channel || !channel.isTextBased()) problems.push(`${BOARDS[board].label}: not a text channel I can see`);
    else {
      const lacks = missing(channel, me, board);
      if (lacks.length) problems.push(`${BOARDS[board].label} in <#${id}>: ${lacks.join(', ')}`);
    }
  }
  if (problems.length) return interaction.editReply(`❌ I'm missing permissions. Give my role these, then run it again:\n${problems.join('\n')}`);
  await apply(guild.id, choices);
  return interaction.editReply(`✅ Done. The boards appear within a few seconds.\n${showBoards(guild)}`);
}

async function runAdmin(interaction, fail) {
  if (!host.isOwner(interaction.user.id)) return fail(interaction, 'Only the bot owners (`ADMIN_IDS` in `.env`) can do this.');
  const action = interaction.options.getString('action');
  const reply = (content) => interaction.reply({ content, flags: EPHEMERAL, allowedMentions: { parse: [] } });
  if (action === 'list') {
    const { owners, added } = host.adminList();
    const names = (ids) => ids.map((id) => `<@${id}> (\`${id}\`)`).join('\n') || 'none';
    return reply(`👑 **Owners**\n${names(owners)}\n🛠️ **Added admins**\n${names(added)}`);
  }
  const text = String(interaction.options.getString('user') || '').trim();
  const match = /^(?:<@!?(\d{15,21})>|(\d{15,21}))$/.exec(text);
  if (!match) return fail(interaction, 'Put one ping or user ID in `user`, like `@name` or `123456789012345678`.');
  const id = match[1] || match[2];
  if (host.isOwner(id)) return fail(interaction, 'That is an owner already. Owners are changed in `.env`.');
  if (action === 'add') {
    const user = await interaction.client.users.fetch(id).catch(() => null);
    if (!user) return fail(interaction, 'No Discord user has that ID.');
    if (user.bot) return fail(interaction, "Bots can't be admins.");
    return reply(host.setAdmin(id, true) ? `✅ <@${id}> (${user.username}) is now a bot admin.` : `<@${id}> is already an admin.`);
  }
  return reply(host.setAdmin(id, false) ? `✅ <@${id}> is no longer a bot admin.` : `<@${id}> was not an added admin.`);
}

module.exports = function register({ add, fail }) {
  const setup = new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Server managers: choose where the live boards go')
    .setDefaultMemberPermissions(P.ManageGuild)
    .setDMPermission(false)
    .addStringOption((o) =>
      o.setName('action').setDescription('Leave empty to see the current setup').addChoices(
        { name: 'show the setup', value: 'show' },
        { name: 'create channels for me', value: 'create' },
        { name: 'one channel for everything', value: 'one' },
        { name: 'choose channels', value: 'choose' },
        { name: 'turn off', value: 'off' },
        { name: 'invite link', value: 'invite' },
        { name: 'post all updates', value: 'updates' },
      ),
    )
    .addChannelOption((o) => o.setName('channel').setDescription('For "one channel" or "post all updates": which one').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement));
  for (const [board, def] of Object.entries(BOARDS)) {
    setup.addChannelOption((o) => o.setName(board).setDescription(def.about).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement));
  }
  add(setup, (interaction) => runSetup(interaction, fail));

  add(
    new SlashCommandBuilder()
      .setName('botadmin')
      .setDescription('Bot owners: add or remove bot admins')
      .setDefaultMemberPermissions(P.ManageGuild)
      .addStringOption((o) => o.setName('action').setDescription('What to do').setRequired(true).addChoices({ name: 'add', value: 'add' }, { name: 'remove', value: 'remove' }, { name: 'list', value: 'list' }))
      .addStringOption((o) => o.setName('user').setDescription('Ping them or paste their user ID')),
    (interaction) => runAdmin(interaction, fail),
  );
};

// Says hello in a new server and prints the invite link at startup.
module.exports.start = (client, id) => {
  clientId = id;
  client.once('clientReady', () => console.log(`Invite link: ${inviteLink()}`));
  client.on('guildCreate', async (guild) => {
    try {
      const me = await guild.members.fetchMe();
      const usable = (channel) => channel && channel.type === ChannelType.GuildText && channel.permissionsFor(me).has([P.ViewChannel, P.SendMessages]);
      const target = usable(guild.systemChannel) ? guild.systemChannel : guild.channels.cache.find(usable);
      if (target) await target.send(`🍀 **Thanks for adding Local Luck!**\n${HELP}`);
    } catch (error) {
      console.warn('Could not welcome a server:', error.message);
    }
  });
};
