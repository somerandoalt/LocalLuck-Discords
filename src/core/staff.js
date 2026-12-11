'use strict';
// "Staff" are the people who can give, rig or spawn things: the bot's owners and
// admins (ADMIN_IDS and /botadmin), and the script's hosts and rig admins (sent
// by the script with its polls). While they are staff they are left off the
// leaderboards and pay no tax. Server admins are not staff: they can't do either.
// The script has the same rule (Config.IsStaff).

const host = require('./host');
const store = require('./store');

// Is the player with this id (Roblox account or bot profile) staff right now?
function isStaff(playerId) {
  const id = String(playerId);
  const rig = host.current();
  if ((rig.admins && rig.admins[id]) || (rig.hosts && rig.hosts[id])) return true;
  const discordId = store.ownerOf(id);
  return Boolean(discordId) && host.isAdmin(discordId);
}

// The bot admins' linked Roblox accounts, for the script.
function robloxIds() {
  const { owners, added } = host.adminList();
  return [...owners, ...added].map((discordId) => store.linkedOf(discordId)).filter(Boolean).map(String);
}

module.exports = { isStaff, robloxIds };
