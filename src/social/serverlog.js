'use strict';
// The bot owner's server log: which servers the bot is in, with some stats.
//   - one overview message that keeps itself up to date
//   - a message when a server adds or removes the bot (also noticed after downtime)
// Servers the bot was already in are recorded the first time this runs.
// Kept in data/serverlog.json.

const fs = require('fs');
const path = require('path');
const { EmbedBuilder, escapeMarkdown } = require('discord.js');
const channels = require('../core/channels');

const FILE = path.join(__dirname, '..', '..', 'data', 'serverlog.json');
const SPOT = { key: 'serverlog', id: channels.IDS.serverlog };

let saved = { guilds: {}, queue: [] };
try {
  if (fs.existsSync(FILE)) saved = { ...saved, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (error) {
  console.warn('serverlog.json is damaged, the server log starts over');
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(saved));
  } catch (error) {
    console.warn('Could not save serverlog.json:', error.message);
  }
}

let client = null;
const stamp = (ms, style = 'd') => `<t:${Math.floor(ms / 1000)}:${style}>`;
const count = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '?');
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const title = (entry) => escapeMarkdown(clip(entry.name || 'Unknown server', 80));

const entryOf = (id) => {
  saved.guilds[id] = saved.guilds[id] || { commands: 0, users: [] };
  return saved.guilds[id];
};

// Copies what Discord tells us about a server the bot is in.
function read(guild) {
  const entry = entryOf(guild.id);
  Object.assign(entry, {
    name: guild.name,
    present: true,
    member: true,
    leftAt: null,
    joinedAt: guild.joinedTimestamp || entry.joinedAt || Date.now(),
    createdAt: guild.createdTimestamp,
    ownerId: guild.ownerId,
    members: guild.approximateMemberCount || guild.memberCount,
    online: guild.approximatePresenceCount || entry.online,
    channels: guild.channels.cache.filter((channel) => !channel.isThread() && channel.type !== 4).size || entry.channels,
    roles: Math.max(0, guild.roles.cache.size - 1) || entry.roles,
    boosts: guild.premiumSubscriptionCount || 0,
    tier: guild.premiumTier || 0,
  });
  return entry;
}

function stats(id, entry) {
  const boards = Object.keys(channels.serverChannels(id));
  return [
    `👥 **${count(entry.members)}** members${entry.online ? ` (${count(entry.online)} online)` : ''}`,
    `👑 Owner: <@${entry.ownerId}>`,
    `💬 ${count(entry.channels)} channels | 🎭 ${count(entry.roles)} roles | 🚀 ${count(entry.boosts)} boosts (level ${entry.tier || 0})`,
    `📅 Server made ${stamp(entry.createdAt)} | Bot added ${stamp(entry.joinedAt)}`,
    `🎮 ${count(entry.commands)} commands by ${count(entry.users.length)} player${entry.users.length === 1 ? '' : 's'}${entry.lastUsed ? `, last ${stamp(entry.lastUsed, 'R')}` : ''}`,
    `🖥️ Live boards: ${boards.length ? boards.join(', ') : 'none set with /setup'}`,
  ].join('\n');
}

const EVENTS = {
  joined: { color: 0x2b9348, text: '📥 Added to a server' },
  already: { color: 0x457b9d, text: '📌 Already in this server' },
  left: { color: 0xc1121f, text: '📤 Removed from a server' },
  commands: { color: 0xe9c46a, text: '⚠️ Commands used without the bot being a member' },
};

function queue(type, id) {
  const entry = saved.guilds[id];
  const body =
    type === 'commands'
      ? `Server ID \`${id}\`\nOnly the slash commands were added there. Boards and \`/setup\` need the **bot** invite.`
      : `**${title(entry)}** (\`${id}\`)\n${stats(id, entry)}`;
  saved.queue.push({ type, body, at: Date.now() });
  persist();
}

function overview() {
  const all = Object.entries(saved.guilds);
  const inside = all.filter(([, entry]) => entry.present).sort((a, b) => (b[1].members || 0) - (a[1].members || 0));
  const outside = all.filter(([, entry]) => entry.member === false);
  const gone = all.filter(([, entry]) => entry.member && !entry.present);
  const members = inside.reduce((sum, [, entry]) => sum + (entry.members || 0), 0);
  const commands = all.reduce((sum, [, entry]) => sum + (entry.commands || 0), 0);
  const players = new Set(all.flatMap(([, entry]) => entry.users)).size;
  const head = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('🛰️ Local Luck servers')
    .setDescription(
      `**${count(inside.length)}** server${inside.length === 1 ? '' : 's'} | **${count(members)}** members\n` +
        `${count(commands)} commands by ${count(players)} player${players === 1 ? '' : 's'} since logging began\n` +
        `Removed: ${count(gone.length)} | Commands only (bot not a member): ${count(outside.length)}`,
    );
  // A message holds 6000 characters in total, so the biggest servers come first.
  const embeds = [head];
  let size = 400;
  let shown = 0;
  for (const [id, entry] of inside.slice(0, 9)) {
    const text = `\`${id}\`\n${stats(id, entry)}`;
    const name = title(entry);
    if (size + text.length + name.length > 5700) break;
    size += text.length + name.length;
    shown += 1;
    embeds.push(new EmbedBuilder().setColor(0x2b9348).setTitle(name).setDescription(text));
  }
  if (inside.length > shown) head.setFooter({ text: `Showing the ${shown} biggest, ${inside.length - shown} more not listed` });
  return { embeds };
}

// Sends waiting log messages, then updates the overview. Anything that could not
// be sent stays queued for the next try.
function flush() {
  if (!client || !client.isReady()) return Promise.resolve();
  return channels.serial(SPOT.key, async () => {
    if (saved.queue.length) {
      const target = await channels.channel(SPOT.id);
      while (saved.queue.length) {
        const item = saved.queue[0];
        const kind = EVENTS[item.type] || EVENTS.joined;
        const embed = new EmbedBuilder().setColor(kind.color).setTitle(kind.text).setDescription(clip(item.body, 4000)).setTimestamp(item.at);
        await target.send({ embeds: [embed], allowedMentions: { parse: [] } });
        saved.queue.shift();
        persist();
      }
    }
    await channels.put(SPOT, overview());
  });
}

// Reads every server again, with fresh member counts.
async function scan() {
  const present = new Set(client.guilds.cache.keys());
  for (const id of present) {
    let guild = client.guilds.cache.get(id);
    guild = (await client.guilds.fetch({ guild: id, withCounts: true, force: true }).catch(() => null)) || guild;
    if (!guild || guild.available === false) continue;
    const known = saved.guilds[id] && saved.guilds[id].present;
    const before = saved.guilds[id] && saved.guilds[id].leftAt;
    read(guild);
    // The first run records the servers the bot was already in.
    if (!known) queue(saved.started || before ? 'joined' : 'already', id);
  }
  // Removed while the bot was off.
  for (const [id, entry] of Object.entries(saved.guilds)) {
    if (entry.present && !present.has(id)) {
      Object.assign(entry, { present: false, leftAt: Date.now() });
      queue('left', id);
    }
  }
  saved.started = true;
  persist();
  await flush();
}

let dirty = false;

// Called for every slash command, to count how much each server plays.
function touch(interaction) {
  const id = interaction.guildId;
  if (!id) return;
  const isNew = !saved.guilds[id];
  const entry = entryOf(id);
  entry.commands = (entry.commands || 0) + 1;
  entry.lastUsed = Date.now();
  if (!entry.users.includes(interaction.user.id)) entry.users.push(interaction.user.id);
  dirty = true;
  if (isNew && !client.guilds.cache.has(id)) {
    entry.member = false;
    queue('commands', id);
  }
}

function start(value) {
  client = value;
  const report = (what) => (error) => console.warn(`Server log (${what}) failed:`, error.message);
  client.on('guildCreate', async (guild) => {
    try {
      read((await client.guilds.fetch({ guild: guild.id, withCounts: true, force: true }).catch(() => null)) || guild);
      queue('joined', guild.id);
      await flush();
    } catch (error) {
      report('join')(error);
    }
  });
  client.on('guildDelete', (guild) => {
    // `available: false` is a Discord outage, not a removal.
    const entry = saved.guilds[guild.id];
    if (guild.available === false || !entry || !entry.present) return;
    Object.assign(entry, { present: false, leftAt: Date.now() });
    queue('left', guild.id);
    flush().catch(report('leave'));
  });
  client.once('clientReady', () => {
    scan().catch(report('startup'));
    setInterval(() => scan().catch(report('refresh')), 10 * 60000).unref();
    setInterval(() => {
      if (!dirty) return;
      dirty = false;
      persist();
      flush().catch(report('usage'));
    }, 60000).unref();
  });
}

module.exports = { start, touch };
