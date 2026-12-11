'use strict';
// Gun and glove pairs (the script's !pairs and the pair bonus on !sell). A gun
// and a glove with the same finish, from a gun case and its gloves case, make a
// matching pair; selling both together multiplies their combined value.
// Case kinds and the multiplier come from botdata.json (Cases[*].Kind/PairSet,
// Gloves.PairMultiplier).

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');

const finishOf = (name) => {
  const match = String(name).match(/\|\s*(.+)$/);
  return match ? match[1] : null;
};

// Pair key and side ('gun' or 'glove') of an item, or null.
function pairInfo(loaded, item) {
  if (!loaded || !loaded.Cases) return null;
  const caseDef = Object.values(loaded.Cases).find((def) => def.Name === item.CaseName);
  if (!caseDef || !caseDef.PairSet) return null;
  const finish = finishOf(item.Name);
  if (!finish) return null;
  const key = `${caseDef.PairSet}:${finish.toLowerCase()}`;
  if (caseDef.Kind === 'glove') return { key, side: 'glove' };
  // Gloves that drop from a gun case are not the gun half of a pair.
  if (String(item.Name).includes('Glove')) return null;
  return { key, side: 'gun' };
}

// Each item is used in at most one pair, best items first.
function findPairs(loaded, items) {
  const groups = new Map();
  for (const item of items) {
    const info = pairInfo(loaded, item);
    if (!info) continue;
    if (!groups.has(info.key)) groups.set(info.key, { gun: [], glove: [] });
    groups.get(info.key)[info.side].push(item);
  }
  const found = [];
  for (const group of groups.values()) {
    group.gun.sort((a, b) => b.Value - a.Value);
    group.glove.sort((a, b) => b.Value - a.Value);
    for (let i = 0; i < Math.min(group.gun.length, group.glove.length); i += 1) found.push({ gun: group.gun[i], glove: group.glove[i] });
  }
  return found;
}

// Extra coins for the pairs among items being sold: { bonus, pairs }.
function bonusFor(loaded, sold) {
  const gloves = (loaded && loaded.Gloves) || {};
  const multiplier = gloves.PairMultiplier || 1;
  if (gloves.Enabled === false || multiplier <= 1) return { bonus: 0, pairs: 0 };
  const found = findPairs(loaded, sold);
  const bonus = found.reduce((sum, pair) => sum + Math.floor((pair.gun.Value + pair.glove.Value) * (multiplier - 1) + 0.5), 0);
  return { bonus, pairs: found.length };
}

function register({ add, num, fail, itemLabel }) {
  add(new SlashCommandBuilder().setName('pairs').setDescription('Matching gun and glove pairs in your inventory'), async (interaction) => {
    const loaded = game.get();
    if (!loaded) return fail(interaction, 'The case data is not available yet. Run `!exportbot` in the script.');
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const pairs = findPairs(loaded, found.data.Items || []);
    if (pairs.length === 0) return interaction.reply({ content: '🧤 No matching pairs yet. Open a gun case and its gloves case (see `/cases`) and match the skins.', flags: MessageFlags.Ephemeral });
    const lines = pairs.map((pair) => `\`${pair.gun.Id}\` + \`${pair.glove.Id}\` ${finishOf(pair.gun.Name) || pair.gun.Name} — ${itemLabel(pair.gun)} & ${itemLabel(pair.glove)}`);
    return interaction.reply({ content: `🧤 **Pairs** (${pairs.length})\n${lines.join('\n').slice(0, 1800)}\nSell them together with \`/sell item:pairs\` for bonus value.`, flags: MessageFlags.Ephemeral });
  });
}

module.exports = Object.assign(register, { findPairs, bonusFor });
