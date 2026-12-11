'use strict';
// Suggestions and bug reports. Players use the buttons on the panel in
// #suggestions (or /suggest). Every one is saved to suggestions.json and posted
// in the review channel, where bot admins mark it as added, in the works, on the
// backburner or blocked. Repeats and spam are warned about or turned away.

const path = require('path');
const {
  SlashCommandBuilder, EmbedBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const store = require('../core/store');
const host = require('../core/host');
const shared = require('../core/shared');
const channels = require('../core/channels');

const FILE = path.join(store.PLAYERS_DIR, '..', 'suggestions.json');
const EPHEMERAL = MessageFlags.Ephemeral;
const PAGE = 8;
const COOLDOWN = 60000;

const TYPES = { idea: '💡 Idea', bug: '🐛 Bug', balance: '⚖️ Balance', other: '💬 Other' };
const STATUSES = {
  new: { label: '🆕 New', color: 0x5865f2 },
  added: { label: '✅ Added', color: 0x2b9348, button: ButtonStyle.Success },
  progress: { label: '🛠️ In the works', color: 0xe9c46a, button: ButtonStyle.Primary },
  backburner: { label: '🕒 Backburner', color: 0x8d99ae, button: ButtonStyle.Secondary },
  blocked: { label: '⛔ Blocked', color: 0xd62828, button: ButtonStyle.Danger },
};

const lastSent = new Map();
const strikes = new Map(); // userId -> times of turned away messages

function load() {
  const list = shared.readJson(FILE);
  if (!Array.isArray(list)) return [];
  // Entries saved by the first version have no id or status.
  list.forEach((entry, index) => {
    if (!entry.id) entry.id = index + 1;
    if (!STATUSES[entry.status]) entry.status = 'new';
  });
  return list;
}

const save = (list) => shared.writeJson(FILE, list.slice(-1000));

// Repeats and spam ----------------------------------------------------------------

const FILLER = new Set('a an the to of and or for in on is it i we you can could would should please add make more be so that this with have has'.split(' '));
const normal = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const wordsOf = (text) => new Set(normal(text).split(' ').filter((word) => word && !FILLER.has(word)).map((word) => word.replace(/s$/, '')));

// 0 to 1: how many of the meaningful words two messages share.
function similarity(a, b) {
  const left = wordsOf(a);
  const right = wordsOf(b);
  if (left.size < 3 || right.size < 3) return 0;
  let both = 0;
  for (const word of left) if (right.has(word)) both += 1;
  return both / (left.size + right.size - both);
}

// -> { reject: why } or { warnings: [] }
function check(list, userId, message) {
  const text = normal(message);
  const words = text.split(' ').filter(Boolean);
  if (text.replace(/ /g, '').length < 10) return { reject: 'That is too short. Describe it in a full sentence.' };
  if (/(.)\1{9,}/u.test(message) || (words.length >= 8 && new Set(words).size / words.length < 0.35)) return { reject: 'That looks like spam (the same thing over and over).' };
  if (/discord\.gg\/|discord(app)?\.com\/invite|@everyone|@here/i.test(message)) return { reject: 'Invites and mass pings are not allowed.' };

  const recent = list.filter((entry) => entry.discordId === userId && Date.now() - Date.parse(entry.at) < 3600000);
  if (recent.length >= 8) return { reject: 'You have sent a lot in the last hour. Try again later.' };

  const same = list.find((entry) => normal(entry.message) === text);
  if (same) return { reject: `That was already sent as #${same.id} (${STATUSES[same.status].label}).` };

  let closest = null;
  let score = 0;
  for (const entry of list) {
    const value = similarity(entry.message, message);
    if (value > score) {
      score = value;
      closest = entry;
    }
  }
  const warnings = [];
  if (closest && score >= 0.6) {
    if (closest.status === 'blocked') return { reject: `That is too close to #${closest.id}, which was blocked.` };
    warnings.push(`Looks like a repeat of #${closest.id}`);
  }
  if (recent.length >= 3) warnings.push(`Possible spam: ${recent.length + 1} messages from this player within an hour`);
  if (words.some((word) => word.length > 25) || !/[aeiouy]/i.test(text)) warnings.push('Possible spam: hard to read');
  if (/https?:\/\//i.test(message)) warnings.push('Contains a link, open with care');
  return { warnings };
}

// Review channel ------------------------------------------------------------------

function reviewPayload(entry) {
  const status = STATUSES[entry.status];
  const embed = new EmbedBuilder()
    .setColor(status.color)
    .setTitle(`${TYPES[entry.type] || TYPES.other} #${entry.id}`)
    .setDescription(entry.message)
    .addFields({ name: 'Status', value: status.label, inline: true }, { name: 'From', value: `<@${entry.discordId}> (${entry.name})`, inline: true })
    .setTimestamp(new Date(entry.at));
  if (entry.warnings && entry.warnings.length) embed.addFields({ name: '⚠️ Warnings', value: entry.warnings.join('\n').slice(0, 1024) });
  const row = new ActionRowBuilder().addComponents(
    Object.entries(STATUSES)
      .filter(([, def]) => def.button !== undefined)
      .map(([key, def]) => new ButtonBuilder().setCustomId(`sg:set:${entry.id}:${key}`).setLabel(def.label).setStyle(def.button).setDisabled(entry.status === key)),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

async function postReview(id) {
  if (!channels.ready()) return;
  try {
    const entry = load().find((candidate) => candidate.id === id);
    if (!entry) return;
    const target = await channels.channel('review');
    const message = await target.send(reviewPayload(entry));
    const list = load();
    const stored = list.find((candidate) => candidate.id === id);
    if (stored) stored.reviewMessageId = message.id;
    save(list);
  } catch (error) {
    channels.warn('review', error);
  }
}

// Sending -------------------------------------------------------------------------

async function submit(interaction, type, raw) {
  const userId = interaction.user.id;
  const message = String(raw || '').trim().slice(0, 1000);
  const answer = (content) => interaction.reply({ content, flags: EPHEMERAL, allowedMentions: { parse: [] } });
  const bad = (strikes.get(userId) || []).filter((at) => Date.now() - at < 600000);
  if (bad.length >= 3) return answer('⛔ Too many rejected messages. Wait 10 minutes.');
  const wait = COOLDOWN - (Date.now() - (lastSent.get(userId) || 0));
  if (wait > 0) return answer(`⏳ Please wait ${Math.ceil(wait / 1000)}s before sending another one.`);

  const list = load();
  const result = check(list, userId, message);
  if (result.reject) {
    strikes.set(userId, [...bad, Date.now()]);
    return answer(`⚠️ ${result.reject}`);
  }
  lastSent.set(userId, Date.now());
  const id = list.reduce((top, entry) => Math.max(top, entry.id), 0) + 1;
  list.push({ id, at: new Date().toISOString(), discordId: userId, name: interaction.user.username, type, message, status: 'new', warnings: result.warnings });
  save(list);
  postReview(id);
  const warned = result.warnings.length ? `\n⚠️ Flagged: ${result.warnings.join('; ')}` : '';
  return answer(`Thanks! Your ${type === 'bug' ? 'bug report' : type} was sent as **#${id}**.${warned}`);
}

// Panel and list ------------------------------------------------------------------

function panel() {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('📮 Suggestions and bug reports')
    .setDescription('Press a button to send an idea or report a bug, or to see everything that has been sent and where it stands.\nPlease check the list first: repeats and spam are flagged or turned away.');
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('sg:new:idea').setLabel('Suggest something').setEmoji('💡').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('sg:new:bug').setLabel('Report a bug').setEmoji('🐛').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('sg:page:0').setLabel('View suggestions').setEmoji('📋').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed.toJSON()], components: [row.toJSON()] };
}

function listPage(wanted) {
  const list = load().slice().reverse();
  const pages = Math.max(1, Math.ceil(list.length / PAGE));
  const page = Math.min(Math.max(wanted, 0), pages - 1);
  const lines = list.slice(page * PAGE, (page + 1) * PAGE).map((entry) => {
    // Blocked text is not shown again.
    const text = entry.status === 'blocked' ? '*(hidden)*' : entry.message.replace(/\s+/g, ' ').slice(0, 160) + (entry.message.length > 160 ? '…' : '');
    const warnings = entry.warnings && entry.warnings.length ? `\n⚠️ ${entry.warnings.join('; ')}` : '';
    return `**#${entry.id}** ${TYPES[entry.type] || TYPES.other} | ${STATUSES[entry.status].label}\n${text}${warnings}`;
  });
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('📋 Suggestions and bug reports')
    .setDescription((lines.join('\n\n') || 'Nothing has been sent yet.').slice(0, 4096))
    .setFooter({ text: `Page ${page + 1} of ${pages} | ${list.length} total` });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`sg:turn:${page - 1}`).setLabel('Newer').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
    new ButtonBuilder().setCustomId(`sg:turn:${page + 1}`).setLabel('Older').setStyle(ButtonStyle.Secondary).setDisabled(page >= pages - 1),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

function modal(type) {
  const input = new TextInputBuilder()
    .setCustomId('message')
    .setLabel(type === 'bug' ? 'What went wrong? How can we repeat it?' : 'What would you like to see?')
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(10)
    .setMaxLength(1000)
    .setRequired(true);
  return new ModalBuilder()
    .setCustomId(`sg:modal:${type}`)
    .setTitle(type === 'bug' ? 'Report a bug' : 'Suggest something')
    .addComponents(new ActionRowBuilder().addComponents(input));
}

// -> true if the button or form was one of these.
async function onComponent(interaction) {
  const [prefix, action, value, extra] = String(interaction.customId || '').split(':');
  if (prefix !== 'sg') return false;
  if (action === 'new') await interaction.showModal(modal(value === 'bug' ? 'bug' : 'idea'));
  else if (action === 'modal') await submit(interaction, value === 'bug' ? 'bug' : 'idea', interaction.fields.getTextInputValue('message'));
  else if (action === 'page') await interaction.reply({ ...listPage(Number(value) || 0), flags: EPHEMERAL });
  else if (action === 'turn') await interaction.update(listPage(Number(value) || 0));
  else if (action === 'set') {
    if (!host.isAdmin(interaction.user.id)) {
      await interaction.reply({ content: '❌ Only the bot admins can change this. (`ADMIN_IDS` in `.env`.)', flags: EPHEMERAL });
      return true;
    }
    const list = load();
    const entry = list.find((candidate) => candidate.id === Number(value));
    if (!entry || !STATUSES[extra]) {
      await interaction.reply({ content: '❌ That suggestion is no longer saved.', flags: EPHEMERAL });
      return true;
    }
    entry.status = extra;
    entry.reviewMessageId = interaction.message.id;
    save(list);
    await interaction.update(reviewPayload(entry));
  }
  return true;
}

module.exports = function register({ add }) {
  add(
    new SlashCommandBuilder()
      .setName('suggest')
      .setDescription('Send feedback, an idea or a bug report to the admins')
      .addStringOption((o) => o.setName('message').setDescription('What you would like to say').setRequired(true).setMaxLength(1000))
      .addStringOption((o) =>
        o.setName('type').setDescription('What kind of feedback (default: idea)').addChoices(
          { name: 'Idea', value: 'idea' },
          { name: 'Bug', value: 'bug' },
          { name: 'Balance', value: 'balance' },
          { name: 'Other', value: 'other' },
        ),
      ),
    async (interaction) => submit(interaction, interaction.options.getString('type') || 'idea', interaction.options.getString('message')),
  );
};

// Posts the panel, and any saved suggestion the review channel never got.
async function start() {
  await channels.upsert('suggestions', panel());
  const missing = load().filter((entry) => !entry.reviewMessageId).slice(-25);
  for (const entry of missing) await postReview(entry.id);
}

const postPanels = () => channels.upsert('suggestions', panel());

Object.assign(module.exports, { onComponent, start, postPanels, check, similarity });
