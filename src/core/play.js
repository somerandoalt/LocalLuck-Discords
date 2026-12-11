'use strict';
// /do and its shortcuts: every other player command of the script (stocks,
// lottery, taxes, crime, cars, shop, stash, tasks, blackjack, trading...) run
// through the script itself, for the linked player, whether or not they are in
// the Roblox server. The script keeps the rules and the state; the bot sends
// the command, gets back what the script said, and shows it.
//
// Prompts: when the answer needs a follow-up the reply gets buttons:
//   - "...say !xyz confirm"  -> a Confirm button
//   - blackjack hands        -> Hit / Stand / Double buttons
//   - "Usage: !xyz ..."      -> an "Enter arguments" button that opens a form

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const store = require('./store');
const game = require('./gamedata');
const host = require('./host');

const EPHEMERAL = MessageFlags.Ephemeral;

function trim(text) {
  return text.length > 1900 ? `${text.slice(0, 1890)}…` : text;
}

// Runs "command args" for a Discord user in the script. -> { ok, lines, error }
async function runFor(discordId, text) {
  const roblox = store.robloxOf(discordId);
  if (!roblox) return { ok: false, error: 'You have not linked a Roblox account yet. Use `/link`.' };
  const tokens = String(text).replace(/^!/, '').trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ok: false, error: 'Say which command to run.' };
  const loaded = game.get();
  const name = tokens[0].toLowerCase();
  if (loaded && loaded.PlayerCommands && !loaded.PlayerCommands.includes(name)) {
    return { ok: false, error: `The script has no command called \`!${name}\`. Use \`/career do\` and pick one from the list.` };
  }
  return host.enqueue('__run', [roblox, store.nameOf(roblox) || String(roblox), ...tokens]);
}

// Buttons for whatever the answer is asking the player to do next.
function promptsFor(discordId, text, lines) {
  const joined = lines.join('\n');
  const buttons = [];

  const confirm = /!(\w+)((?:\s+[^\s|!]+)*?)\s+confirm\b/i.exec(joined);
  if (confirm) {
    const command = `${confirm[1]}${confirm[2]} confirm`.slice(0, 80);
    buttons.push(new ButtonBuilder().setCustomId(`run:${discordId}:${command}`).setLabel('Confirm').setStyle(ButtonStyle.Danger));
  }

  if (/!hit\b/i.test(joined) && /!stand\b/i.test(joined)) {
    buttons.push(new ButtonBuilder().setCustomId(`run:${discordId}:hit`).setLabel('Hit').setStyle(ButtonStyle.Primary));
    buttons.push(new ButtonBuilder().setCustomId(`run:${discordId}:stand`).setLabel('Stand').setStyle(ButtonStyle.Secondary));
    if (/!double\b/i.test(joined)) buttons.push(new ButtonBuilder().setCustomId(`run:${discordId}:double`).setLabel('Double').setStyle(ButtonStyle.Success));
  }

  const usage = /usage:?\s*!(\w+)/i.exec(joined);
  if (usage && !confirm) {
    buttons.push(new ButtonBuilder().setCustomId(`ask:${discordId}:${usage[1]}`.slice(0, 100)).setLabel('Enter arguments').setStyle(ButtonStyle.Primary));
  }

  return buttons.length ? [new ActionRowBuilder().addComponents(buttons.slice(0, 5))] : [];
}

function view(discordId, text, result) {
  if (!result.ok) return { content: trim(`❌ \`!${text}\`: ${result.error || 'failed'}`), components: [] };
  const lines = result.lines.length ? result.lines : ['(it ran, nothing was printed)'];
  return { content: trim(`**!${text}**\n${lines.join('\n')}`), components: promptsFor(discordId, text, lines) };
}

async function respond(interaction, text, ephemeral) {
  await interaction.deferReply(ephemeral ? { flags: EPHEMERAL } : {});
  const result = await runFor(interaction.user.id, text);
  return interaction.editReply(view(interaction.user.id, text, result));
}

module.exports = function register({ add, fail }) {
  // /do ------------------------------------------------------------------------
  const doEntry = add(
    new SlashCommandBuilder()
      .setName('do')
      .setDescription("Run any of the script's player commands (stocks, lottery, crime, cars, shop...)")
      .addStringOption((o) => o.setName('command').setDescription('The command without the !').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('args').setDescription('Arguments, like: buy ACME 10'))
      .addBooleanOption((o) => o.setName('public').setDescription('Show the answer to everyone in the channel')),
    async (interaction) => {
      const text = `${interaction.options.getString('command').replace(/^!/, '')} ${interaction.options.getString('args') || ''}`.trim();
      return respond(interaction, text, interaction.options.getBoolean('public') !== true);
    },
  );
  doEntry.autocomplete = async (interaction) => {
    const loaded = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    if (!loaded || !loaded.PlayerCommands) return interaction.respond([]);
    return interaction.respond(loaded.PlayerCommands.filter((name) => name.includes(typed)).slice(0, 25).map((name) => ({ name, value: name })));
  };

  // Shortcuts for the busiest ones.
  function shortcut(name, description, command, optionName, optionText) {
    const builder = new SlashCommandBuilder().setName(name).setDescription(description);
    if (optionName) builder.addStringOption((o) => o.setName(optionName).setDescription(optionText));
    add(builder, (interaction) => {
      const extra = optionName ? interaction.options.getString(optionName) || '' : '';
      return respond(interaction, `${command} ${extra}`.trim(), false);
    });
  }

  // The stock commands live in stocks.js now (native while the script is offline).
  void shortcut;
};

// Buttons and forms ------------------------------------------------------------

async function onComponent(interaction) {
  const parts = interaction.customId.split(':');
  const kind = parts[0];
  const owner = parts[1];
  const rest = parts.slice(2).join(':');

  if (!['run', 'ask', 'askmodal'].includes(kind)) return false;
  if (interaction.user.id !== owner) {
    await interaction.reply({ content: '❌ This button belongs to someone else.', flags: EPHEMERAL });
    return true;
  }

  if (kind === 'run') {
    await respond(interaction, rest, true);
    return true;
  }

  if (kind === 'ask') {
    const modal = new ModalBuilder().setCustomId(`askmodal:${owner}:${rest}`).setTitle(`!${rest}`.slice(0, 45));
    const input = new TextInputBuilder().setCustomId('args').setLabel('Arguments').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
    return true;
  }

  const args = interaction.fields.getTextInputValue('args');
  await respond(interaction, `${rest} ${args}`.trim(), true);
  return true;
}

module.exports.onComponent = onComponent;
module.exports.respond = respond;
