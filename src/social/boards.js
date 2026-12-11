'use strict';
// The live channels:
//   #events        one board with the weekend, luck and XP boosts and host events
//   #seasons       one board with the running seasons and what can be bought
//   #mayor-voting  one post per term: ups and downs of each mayor, vote by reaction
//   tutorial       a short guide for new players
//   updates        every changelog entry, posted once (see updates.js)

const { EmbedBuilder } = require('discord.js');
const channels = require('../core/channels');
const events = require('../core/events');
const mayors = require('../core/mayor');
const host = require('../core/host');
const game = require('../core/gamedata');
const seasons = require('../items/seasons');
const sale = require('../items/sale');
const updates = require('./updates');

const stamp = (seconds, style = 'R') => `<t:${Math.floor(seconds)}:${style}>`;
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
let client = null;

// Tutorial ----------------------------------------------------------------------

// A short guide for new players. Type "/" in Discord and pick the command.
function tutorialBoard() {
  const embed = new EmbedBuilder()
    .setColor(0x2b9348)
    .setTitle('🍀 How to play Local Luck')
    .setDescription('Type `/` in the chat, pick a command and press Enter. No account or setup needed.')
    .addFields(
      { name: '1. Get coins', value: '`/daily` free coins once a day\n`/work` earn more\n`/bal` see what you have' },
      { name: '2. Open your first case', value: '`/cases` see the cases and prices\n`/case` pick one and open it\n`/inv` see your skins' },
      { name: '3. Sell what you do not want', value: '`/sell` then type `last` for your newest skin, or `all` (favourites are kept)' },
      { name: '4. Try your luck', value: '`/flip` `/dice` `/wheel` `/blackjack`\nOnly bet what you are happy to lose.' },
      { name: '5. Do more', value: '`/top` the richest players\n`/career` jobs and levels\n`/money` bank, tax and stocks\n`/crimes` robbing and police\n`/games` Wordle, UNO and tasks' },
      { name: 'Stuck?', value: '`/help` lists everything.\nPlaying the Roblox script too? `/link` shares your coins with it (optional).' },
    );
  return { embeds: [embed] };
}

// Events ------------------------------------------------------------------------

// Remembers each boost or host event once, newest first.
function remember(list) {
  const board = channels.get('eventlog');
  const seen = board.seen || [];
  const log = board.log || [];
  let changed = false;
  for (const [id, text] of list) {
    if (seen.includes(id)) continue;
    seen.push(id);
    log.unshift(`${stamp(Date.now() / 1000, 'f')} ${text}`);
    changed = true;
  }
  if (changed) channels.set('eventlog', { seen: seen.slice(-40), log: log.slice(0, 8) });
}

function eventsBoard() {
  const status = events.status();
  const snapshot = host.scriptOnline() ? host.current().events : null;
  const hosted = snapshot && snapshot.host;
  const found = [];

  const luck = status.luck
    ? `**+${status.luck.value} lucky roll${status.luck.value === 1 ? '' : 's'}** on cases, capsules, pulls and promotions\nEnds ${stamp(status.luck.endsAt)}`
    : 'Not running';
  const xp = status.xp ? `**${status.xp.value}x** crime and hunter XP and work shifts\nEnds ${stamp(status.xp.endsAt)}` : 'Not running';
  if (status.luck) found.push([`luck:${status.luck.endsAt}`, `🍀 Luck boost +${status.luck.value}`]);
  if (status.xp) found.push([`xp:${status.xp.endsAt}`, `✨ XP boost ${status.xp.value}x`]);

  let hostText = 'No host event is running';
  if (hosted && hosted.active) {
    const lines = [`**${hosted.name}**`];
    if (hosted.goal) lines.push(String(hosted.goal));
    if (hosted.endsAt > 0) lines.push(`Ends ${stamp(hosted.endsAt)}`);
    const top = Array.isArray(hosted.top) ? hosted.top : [];
    if (top.length) lines.push(`Standing: ${top.join(' | ')}`);
    hostText = lines.join('\n');
    found.push([`host:${hosted.startedAt}`, `🏆 Host event started: ${hosted.name}`]);
  } else if (hosted && hosted.last) {
    hostText = `No host event is running\nLast one: ${hosted.last}`;
    found.push([`last:${hosted.last}`, `🏁 ${hosted.last}`]);
  }
  remember(found);

  const current = mayors.mayor();
  const log = channels.get('eventlog').log || [];
  const embed = new EmbedBuilder()
    .setColor(status.luck || status.xp || status.weekend || (hosted && hosted.active) ? 0x2b9348 : 0x4f545c)
    .setTitle('🎪 Local Luck events')
    .setDescription('This message updates by itself.')
    .addFields(
      { name: '🎉 Weekend event', value: status.weekend ? `Winnings:${status.weekend}` : 'Not running' },
      { name: '🍀 Luck boost', value: luck, inline: true },
      { name: '✨ XP boost', value: xp, inline: true },
      { name: '🏆 Host event', value: clip(hostText, 1024) },
      { name: '🏛️ Mayor', value: `${current.def.emoji} ${current.def.name}, term ends ${stamp(current.endsAt)}` },
    );
  if (log.length) embed.addFields({ name: '🗒️ Recently', value: clip(log.join('\n'), 1024) });
  return { embeds: [embed] };
}

// Seasons -----------------------------------------------------------------------

function seasonsBoard() {
  const loaded = game.get();
  if (!loaded) return null;
  const view = seasons.board(loaded);
  if (!view) return null;
  const embed = new EmbedBuilder()
    .setColor(0xe9c46a)
    .setTitle('🗓️ Seasons and special buys')
    .setDescription('This message updates by itself.')
    .addFields(
      { name: 'Running now', value: clip(view.running.join('\n') || 'No season is running.', 1024) },
      { name: '🛒 Seasonal items on sale', value: clip(view.selling.join('\n') || 'Nothing seasonal is on sale right now.', 1024) },
      { name: '📦 Limited stock', value: clip(view.limited.join('\n') || 'No limited cases are on sale right now.', 1024) },
    );
  if (view.contraband.length) embed.addFields({ name: '🟠 Fixed supply skins', value: clip(view.contraband.join('\n'), 1024) });
  const daily = sale.lines(loaded);
  if (daily) embed.addFields({ name: '🏷️ Daily sticker sale', value: clip(`${daily.join('\n')}\nNew stickers ${stamp(sale.nextChange())}. Buy with \`/store stickersale\`.`, 1024) });
  embed.addFields({ name: 'Coming up', value: clip(view.upcoming.join('\n') || 'Nothing scheduled.', 1024) });
  return { embeds: [embed] };
}

// Mayor voting ------------------------------------------------------------------

const bare = (emoji) => String(emoji || '').replace(/️/g, '');
const keyOfEmoji = (emoji, candidates) => candidates.find((key) => bare(mayors.MAYORS[key].emoji) === bare(emoji)) || null;
const sides = (m) => `${m.ups.map((text) => `✅ ${text}`).join('\n')}\n${m.downs.map((text) => `❌ ${text}`).join('\n')}`;

function mayorPost() {
  const current = mayors.mayor();
  const election = mayors.election();
  const total = Object.values(election.counts).reduce((sum, n) => sum + n, 0);
  const office = new EmbedBuilder()
    .setColor(0x457b9d)
    .setTitle(`🏛️ Current mayor: ${current.def.emoji} ${current.def.name}`)
    .setDescription(`"${current.def.slogan}"\nTerm ends ${stamp(current.endsAt)}\n\n${sides(current.def)}`);
  const vote = new EmbedBuilder()
    .setColor(0x2b9348)
    .setTitle('🗳️ Vote for the next mayor')
    .setDescription(`React below with the mayor's emoji. One vote each: a new reaction moves your vote.\nVoting closes ${stamp(election.endsAt)} | ${total} vote${total === 1 ? '' : 's'} so far`)
    .addFields(
      election.candidates.map((key) => {
        const m = mayors.MAYORS[key];
        const count = election.counts[key];
        return { name: `${m.emoji} ${m.name}: ${count} vote${count === 1 ? '' : 's'}`, value: `"${m.slogan}"\n${sides(m)}` };
      }),
    );
  return { payload: { embeds: [office, vote] }, term: current.startedAt, candidates: election.candidates };
}

function updateMayorAt(spot) {
  return channels.serial(spot.key, async () => {
    const post = mayorPost();
    const entry = channels.get(spot.key);
    // A new term gets a new post, so last term's reactions don't carry over.
    if (entry.term !== undefined && entry.term !== post.term) {
      const target = await channels.channel(spot.id);
      const old = await channels.find(target, entry.messageId);
      if (old) await old.delete().catch(() => {});
      channels.set(spot.key, { messageId: null, stamp: null, reacted: false });
    }
    channels.set(spot.key, { term: post.term });
    const message = await channels.put(spot, post.payload);
    if (channels.get(spot.key).reacted !== message.id) {
      for (const key of post.candidates) await message.react(mayors.MAYORS[key].emoji);
      channels.set(spot.key, { reacted: message.id });
    }
  });
}

const updateMayor = () => Promise.all(channels.targets('mayor').map(updateMayorAt));

// Takes away the user's reactions for the other candidates (needs Manage Messages).
async function clearOthers(message, userId, keep, candidates) {
  for (const reaction of message.reactions.cache.values()) {
    const key = keyOfEmoji(reaction.emoji.name, candidates);
    if (!key || key === keep) continue;
    await reaction.users.remove(userId).catch(() => {});
  }
}

async function onReaction(reaction, user, added) {
  if (user.bot || !channels.targets('mayor').some((spot) => channels.get(spot.key).messageId === reaction.message.id)) return;
  const candidates = mayors.election().candidates;
  const key = keyOfEmoji(reaction.emoji.name, candidates);
  if (!key) {
    if (added) await reaction.users.remove(user.id).catch(() => {});
    return;
  }
  if (!added) {
    if (mayors.unvote(user.id, key)) await updateMayor();
    return;
  }
  if (mayors.vote(user.id, key).error) return;
  const message = reaction.message.partial ? await reaction.message.fetch() : reaction.message;
  await clearOthers(message, user.id, key, candidates);
  await updateMayor();
}

// Counts reactions added while the bot was off.
async function catchUp() {
  for (const spot of channels.targets('mayor')) {
    try {
      const target = await channels.channel(spot.id);
      const message = await channels.find(target, channels.get(spot.key).messageId);
      if (!message) continue;
      const candidates = mayors.election().candidates;
      for (const reaction of message.reactions.cache.values()) {
        const key = keyOfEmoji(reaction.emoji.name, candidates);
        if (!key) continue;
        const users = await reaction.users.fetch();
        for (const user of users.values()) {
          if (!user.bot && mayors.election().votes[user.id] === undefined) mayors.vote(user.id, key);
        }
      }
    } catch (error) {
      channels.warn(spot.key, error);
    }
  }
  await updateMayor();
}

// Running -----------------------------------------------------------------------

function refresh() {
  if (!channels.ready()) return;
  const build = (name, make) => {
    try {
      const payload = make();
      if (payload) channels.upsert(name, payload);
    } catch (error) {
      console.error(`The ${name} board failed:`, error);
    }
  };
  build('tutorial', tutorialBoard);
  build('events', eventsBoard);
  build('seasons', seasonsBoard);
  updateMayor();
  updates.update();
}

function start(value) {
  client = value;
  const react = (added) => (reaction, user) => {
    onReaction(reaction, user, added).catch((error) => console.warn('Mayor reaction vote failed:', error.message));
  };
  client.on('messageReactionAdd', react(true));
  client.on('messageReactionRemove', react(false));
  client.once('clientReady', () => {
    refresh();
    catchUp().catch((error) => console.warn('Mayor catch-up failed:', error.message));
    setInterval(refresh, 30000).unref();
  });
}

module.exports = { start, refresh };
