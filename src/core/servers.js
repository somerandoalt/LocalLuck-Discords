'use strict';
// Per-server staff and players. A "server admin" is someone with Manage Server (or
// Administrator) in a server, plus anyone they promote with /serveradmin promote.
// Server admins only act inside their own server: they can block people from
// using the bot there, and see who plays there. They never touch coins, items or
// rigging, because the economy is shared by every server.
// Kept in data/servers-mod.json:
//   admins:  { guildId: [discordId] }              promoted by a server's managers
//   blocked: { guildId: { discordId: { by, at, reason } } }
//   members: { guildId: { discordId: lastSeenMs } } who has used the bot there
//   first:   { guildId: { discordId: firstSeenMs } } when they first did (server events need some history)

const fs = require('fs');
const path = require('path');
const { PermissionFlagsBits } = require('discord.js');
const host = require('./host');

const FILE = path.join(__dirname, '..', '..', 'data', 'servers-mod.json');
const MAX_MEMBERS = 50000; // per server, oldest are dropped past this

let state = { admins: {}, blocked: {}, members: {}, first: {} };
try {
  if (fs.existsSync(FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch (error) {
  console.warn('servers-mod.json is damaged, server admins, blocks and server leaderboards start over');
}

let timer = null;
function save() {
  // Players trigger this often, so writes are bunched together.
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(state));
    } catch (error) {
      console.warn('Could not save servers-mod.json:', error.message);
    }
  }, 2000);
  timer.unref();
}
const saveNow = () => {
  if (timer) clearTimeout(timer);
  timer = null;
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch (error) {
    console.warn('Could not save servers-mod.json:', error.message);
  }
};

// Manage Server or Administrator, as Discord reports it for the person who ran the command.
const manages = (interaction) => {
  const perms = interaction.memberPermissions;
  return Boolean(perms && (perms.has(PermissionFlagsBits.ManageGuild) || perms.has(PermissionFlagsBits.Administrator)));
};

// Who may use the server admin commands here.
function isServerAdmin(interaction) {
  const id = interaction.user.id;
  if (host.isAdmin(id)) return true;
  if (!interaction.guildId) return false;
  return manages(interaction) || (state.admins[interaction.guildId] || []).includes(id);
}

// Only the people who manage the server (and the bot's admins) change who is a server admin.
const canPromote = (interaction) => host.isAdmin(interaction.user.id) || (Boolean(interaction.guildId) && manages(interaction));

function setServerAdmin(guildId, userId, on) {
  const list = state.admins[guildId] || [];
  if (list.includes(userId) === on) return false;
  state.admins[guildId] = on ? [...list, userId] : list.filter((id) => id !== userId);
  if (!state.admins[guildId].length) delete state.admins[guildId];
  saveNow();
  return true;
}

const adminsOf = (guildId) => [...(state.admins[guildId] || [])];

function block(guildId, userId, by, reason) {
  state.blocked[guildId] = state.blocked[guildId] || {};
  if (state.blocked[guildId][userId]) return false;
  state.blocked[guildId][userId] = { by, at: Date.now(), reason: String(reason || '').slice(0, 200) };
  saveNow();
  return true;
}

function unblock(guildId, userId) {
  if (!state.blocked[guildId] || !state.blocked[guildId][userId]) return false;
  delete state.blocked[guildId][userId];
  if (!Object.keys(state.blocked[guildId]).length) delete state.blocked[guildId];
  saveNow();
  return true;
}

const blockedList = (guildId) => Object.entries(state.blocked[guildId] || {}).map(([id, entry]) => ({ id, ...entry }));

// Blocked in this server? Staff are never blocked.
function isBlocked(interaction) {
  if (!interaction.guildId) return false;
  const entry = (state.blocked[interaction.guildId] || {})[interaction.user.id];
  return Boolean(entry) && !host.isAdmin(interaction.user.id) && !manages(interaction);
}

// Remembers that this person plays in this server (for the server leaderboard).
function touch(interaction) {
  const guildId = interaction.guildId;
  if (!guildId) return;
  const members = (state.members[guildId] = state.members[guildId] || {});
  const before = members[interaction.user.id] || 0;
  const now = Date.now();
  const first = (state.first[guildId] = state.first[guildId] || {});
  if (!first[interaction.user.id] && !before) first[interaction.user.id] = now;
  // One write per person per hour is plenty for "last seen".
  if (now - before < 3600000) return;
  members[interaction.user.id] = now;
  const ids = Object.keys(members);
  if (ids.length > MAX_MEMBERS) {
    ids.sort((a, b) => members[a] - members[b]).slice(0, ids.length - MAX_MEMBERS).forEach((id) => {
      delete members[id];
      delete first[id];
    });
  }
  save();
}

// Discord ids that played in a server, without those blocked there.
const membersOf = (guildId) => {
  const blocked = state.blocked[guildId] || {};
  return Object.keys(state.members[guildId] || {}).filter((id) => !blocked[id]);
};

// When this person first used the bot in the server: 0 for people recorded before
// this was tracked, null for nobody.
function firstSeen(guildId, userId) {
  const first = (state.first[guildId] || {})[userId];
  if (first) return first;
  return (state.members[guildId] || {})[userId] ? 0 : null;
}

// How many people used the bot in the server since `sinceMs`.
const activeCount = (guildId, sinceMs) => Object.values(state.members[guildId] || {}).filter((seen) => seen >= sinceMs).length;

module.exports = { firstSeen, activeCount, manages, isServerAdmin, canPromote, setServerAdmin, adminsOf, block, unblock, blockedList, isBlocked, touch, membersOf };
