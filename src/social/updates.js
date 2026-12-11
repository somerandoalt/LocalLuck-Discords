'use strict';
// The updates channel: every changelog entry is posted exactly once. Entries come
// from the script's changelog (botdata.json, exported at start, every 10 minutes
// and with !exportbot) and from src/updates.json (updates to the bot). Several new
// entries share one message to keep the channel quiet, and an entry that is
// reworded later is edited where it was posted. What has been posted is kept in
// data/boards.json.

const path = require('path');
const { EmbedBuilder } = require('discord.js');
const channels = require('../core/channels');
const game = require('../core/gamedata');
const shared = require('../core/shared');

const OWN = path.join(__dirname, '..', 'updates.json');
// Discord allows 10 embeds and 6000 characters in a message.
const MAX_EMBEDS = 10;
const MAX_CHARS = 5500;

const keyOf = (entry) => entry.title.toLowerCase();

function clean(raw) {
  if (!raw || typeof raw.Title !== 'string' || !Array.isArray(raw.Notes)) return null;
  const title = raw.Title.trim().slice(0, 200);
  const text = raw.Notes.map((note) => `• ${note}`).join('\n').slice(0, 4000);
  return title && text ? { title, text } : null;
}

// Every entry, oldest first, or null while the script's data has not arrived.
function all() {
  const loaded = game.get();
  if (!loaded || !Array.isArray(loaded.Changelog)) return null;
  const own = shared.readJson(OWN);
  const found = new Map();
  // Both lists are newest first.
  for (const list of [loaded.Changelog, Array.isArray(own) ? own : []]) {
    for (const raw of [...list].reverse()) {
      const entry = clean(raw);
      if (entry) found.set(keyOf(entry), entry);
    }
  }
  return [...found.values()];
}

const embedOf = (entry) => new EmbedBuilder().setColor(0x5865f2).setTitle(`📜 ${entry.title}`).setDescription(entry.text);
const length = (entry) => entry.title.length + entry.text.length + 3;

function pack(entries) {
  const groups = [];
  let group = [];
  let size = 0;
  for (const entry of entries) {
    if (group.length && (group.length >= MAX_EMBEDS || size + length(entry) > MAX_CHARS)) {
      groups.push(group);
      group = [];
      size = 0;
    }
    group.push(entry);
    size += length(entry);
  }
  if (group.length) groups.push(group);
  return groups;
}

// A server added with /setup starts with this many, not the whole history.
const NEW_SERVER = 5;

const update = () => Promise.all(channels.targets('updates').map(updateAt));

function updateAt(spot) {
  return channels.serial(spot.key, async () => {
    const entries = all();
    if (!entries) return;
    const stored = channels.get(spot.key).posted;
    const posted = { ...(stored || {}) };
    if (!stored && !spot.home) {
      for (const entry of entries.slice(0, -NEW_SERVER)) posted[keyOf(entry)] = { messageId: null, slot: 0, title: entry.title, text: entry.text };
      channels.set(spot.key, { posted });
    }
    const fresh = entries.filter((entry) => !posted[keyOf(entry)]);
    const changed = new Set(entries.filter((entry) => posted[keyOf(entry)] && posted[keyOf(entry)].text !== entry.text).map((entry) => posted[keyOf(entry)].messageId));
    if (fresh.length === 0 && changed.size === 0) return;
    const target = await channels.channel(spot.id);
    const byKey = new Map(entries.map((entry) => [keyOf(entry), entry]));

    for (const messageId of changed) {
      const keys = Object.keys(posted).filter((key) => posted[key].messageId === messageId).sort((a, b) => posted[a].slot - posted[b].slot);
      const list = keys.map((key) => byKey.get(key) || { title: posted[key].title, text: posted[key].text });
      const message = messageId ? await channels.find(target, messageId) : null;
      // A reworded entry that no longer fits its message keeps the old text.
      if (message && list.reduce((sum, entry) => sum + length(entry), 0) <= 6000) await message.edit({ embeds: list.map(embedOf), allowedMentions: { parse: [] } });
      keys.forEach((key, index) => {
        posted[key] = { ...posted[key], text: list[index].text };
      });
      channels.set(spot.key, { posted });
    }

    for (const group of pack(fresh)) {
      const message = await target.send({ embeds: group.map(embedOf), allowedMentions: { parse: [] } });
      group.forEach((entry, slot) => {
        posted[keyOf(entry)] = { messageId: message.id, slot, title: entry.title, text: entry.text };
      });
      // Saved after every message, so a failure never posts the same entry twice.
      channels.set(spot.key, { posted });
    }
  });
}

// /setup action:post all updates. Posts every entry, oldest first, in `target`.
// If that is a tracked updates channel, the entries count as posted there, so
// nothing is repeated later. -> the number of entries.
async function postAll(target) {
  const entries = all();
  if (!entries) return 0;
  const spot = channels.targets('updates').find((entry) => entry.id === target.id);
  const job = async () => {
    const posted = spot ? { ...(channels.get(spot.key).posted || {}) } : {};
    for (const group of pack(entries)) {
      const message = await target.send({ embeds: group.map(embedOf), allowedMentions: { parse: [] } });
      group.forEach((entry, slot) => {
        posted[keyOf(entry)] = { messageId: message.id, slot, title: entry.title, text: entry.text };
      });
      if (spot) channels.set(spot.key, { posted });
    }
  };
  // Wait for any update already running in that channel, so nothing is posted twice.
  if (spot) await channels.serial(spot.key, job);
  else await job();
  return entries.length;
}

module.exports = { update, postAll };
