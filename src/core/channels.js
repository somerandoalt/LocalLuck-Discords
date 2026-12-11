'use strict';
// The bot's own Discord channels, and "boards": one message per topic that the
// bot posts once and then edits, so a channel never fills up with repeats.
// Message ids are kept in data/boards.json. Each channel id can be changed in
// .env; the defaults are the Local Luck server's channels.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'data', 'boards.json');

const IDS = {
  events: process.env.EVENTS_BOARD_CHANNEL_ID || '1577312545897713715',
  suggestions: process.env.SUGGEST_PANEL_CHANNEL_ID || '1577312408890904617',
  review: process.env.SUGGEST_REVIEW_CHANNEL_ID || '1577321204711301312',
  seasons: process.env.SEASONS_CHANNEL_ID || '1577312585693528074',
  mayor: process.env.MAYOR_CHANNEL_ID || '1577314329618030623',
  updates: process.env.UPDATES_CHANNEL_ID || '1577336324938014803',
  tutorial: process.env.TUTORIAL_CHANNEL_ID || '1579844389063368775',
  serverlog: process.env.SERVER_LOG_CHANNEL_ID || '1577636119040757882',
};

let client = null;
let saved = {};
try {
  if (fs.existsSync(FILE)) saved = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
} catch (error) {
  console.warn('boards.json is damaged, the boards will be posted again');
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(saved));
  } catch (error) {
    // not fatal
  }
}

const channel = (nameOrId) => client.channels.fetch(IDS[nameOrId] || nameOrId);

// Where each server wants the boards (set with /setup), kept in data/servers.json.
// The built-in channel ids are the home server's and stay until /setup replaces them.
const SERVERS = path.join(__dirname, '..', '..', 'data', 'servers.json');
const BOARDS = ['tutorial', 'events', 'seasons', 'mayor', 'updates', 'suggestions'];
let servers = { guilds: {}, homeOff: {} };
try {
  if (fs.existsSync(SERVERS)) servers = { ...servers, ...JSON.parse(fs.readFileSync(SERVERS, 'utf8')) };
} catch (error) {
  console.warn('servers.json is damaged, only the built-in channels are used');
}

function saveServers() {
  try {
    fs.mkdirSync(path.dirname(SERVERS), { recursive: true });
    fs.writeFileSync(SERVERS, JSON.stringify(servers, null, 1));
  } catch (error) {
    console.warn('Could not save servers.json:', error.message);
  }
}

// Every place board `name` is shown: [{ key, id, guildId, home }]. `key` is where
// its message ids are remembered.
function targets(name) {
  const list = [];
  const seen = new Set();
  if (!servers.homeOff[name]) {
    list.push({ key: name, id: IDS[name], guildId: null, home: true });
    seen.add(IDS[name]);
  }
  for (const [guildId, entry] of Object.entries(servers.guilds)) {
    const id = entry[name];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({ key: id === IDS[name] ? name : `${name}:${id}`, id, guildId, home: id === IDS[name] });
  }
  return list;
}

const serverChannels = (guildId) => ({ ...(servers.guilds[guildId] || {}) });

// choices: { board: channelId, or null to turn it off }. Returns nothing.
async function setServer(guildId, choices) {
  const entry = { ...(servers.guilds[guildId] || {}) };
  for (const [name, id] of Object.entries(choices)) {
    if (!BOARDS.includes(name)) continue;
    // In the home server, a choice replaces the built-in channel.
    const builtIn = await client.channels.fetch(IDS[name]).catch(() => null);
    if (builtIn && builtIn.guildId === guildId) servers.homeOff[name] = id !== IDS[name];
    if (id) entry[name] = id;
    else delete entry[name];
  }
  if (Object.keys(entry).length) servers.guilds[guildId] = entry;
  else delete servers.guilds[guildId];
  saveServers();
}
const warned = new Set();

function warn(name, error) {
  const [board, id] = String(name).split(':');
  const text = `Could not update the ${board} channel (${id || IDS[board]}): ${error.message}. Check that the bot can View Channel, Send Messages, Embed Links and Read Message History there.`;
  if (warned.has(text)) return;
  warned.add(text);
  console.warn(text);
}

const busy = new Map();
// One update per board at a time, so two quick changes never post two messages.
function serial(name, job) {
  const next = (busy.get(name) || Promise.resolve()).then(job).catch((error) => warn(name, error));
  busy.set(name, next);
  return next;
}

// The board's message, or null if it was never posted or has been deleted.
// Other errors (network, permissions) are thrown, so nothing is posted twice.
async function find(target, id) {
  if (!id) return null;
  try {
    return await target.messages.fetch(id);
  } catch (error) {
    if (error.code === 10008) return null;
    throw error;
  }
}

// Posts the board, or edits it when its content changed. Must run inside serial().
async function put(spot, payload) {
  const name = spot.key;
  const entry = saved[name] || {};
  const stamp = JSON.stringify(payload);
  const target = await channel(spot.id);
  let message = await find(target, entry.messageId);
  if (message && entry.stamp === stamp) return message;
  const body = { ...payload, allowedMentions: { parse: [] } };
  if (message) await message.edit(body);
  else message = await target.send(body);
  saved[name] = { ...entry, messageId: message.id, stamp };
  persist();
  return message;
}

module.exports = {
  IDS,
  setClient: (value) => {
    client = value;
  },
  ready: () => client !== null && client.isReady(),
  channel,
  serial,
  find,
  put,
  BOARDS,
  targets,
  serverChannels,
  setServer,
  // `payload` may be a function of the place, for boards that differ per server.
  upsert: (name, payload) => Promise.all(targets(name).map((spot) => serial(spot.key, () => put(spot, typeof payload === 'function' ? payload(spot) : payload)))),
  get: (name) => saved[name] || {},
  set: (name, value) => {
    saved[name] = { ...(saved[name] || {}), ...value };
    persist();
  },
  warn,
};
