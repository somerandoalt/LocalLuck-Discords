'use strict';
// Seasons and limited stock (the script's Items/Seasons): seasonal cases and
// sticker capsules are only sold while their season runs, and limited cases have
// a shared stock that refills on a timer or when their season opens.
// The season list and stock limits come from botdata.json (Seasons, Limited).
// The state (stock left, restock times, host overrides) is limited.json next to
// the players folder, the same file the script uses. While the script is online
// it owns that file, so the bot hands limited cases over; offline the bot keeps
// it up to date itself. Seasons follow the bot machine's calendar.

const path = require('path');
const store = require('../core/store');
const shared = require('../core/shared');

const FILE = path.join(store.PLAYERS_DIR, '..', 'limited.json');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function load() {
  const data = shared.readJson(FILE) || {};
  for (const field of ['Stock', 'Next', 'Windows', 'Over', 'Announced', 'Minted']) {
    if (!data[field] || typeof data[field] !== 'object' || Array.isArray(data[field])) data[field] = {};
  }
  return data;
}

const save = (data) => shared.writeJson(FILE, data);
const seasonsOf = (loaded) => (loaded && loaded.Seasons && Array.isArray(loaded.Seasons.List) ? loaded.Seasons : { Enabled: false, List: [] });
const limitedOf = (loaded) => (loaded && loaded.Limited && loaded.Limited.Cases ? loaded.Limited : { Enabled: false, Cases: {} });
const dateText = (point) => `${MONTHS[point[0] - 1]} ${point[1]}`;
const windowsText = (season) => season.Windows.map((w) => `${dateText(w[0])} - ${dateText(w[1])}`).join(' & ');

// The window the calendar is inside right now, and the year it started.
function naturalWindow(season) {
  const now = new Date();
  const today = (now.getMonth() + 1) * 100 + now.getDate();
  for (const window of season.Windows || []) {
    const from = window[0][0] * 100 + window[0][1];
    const to = window[1][0] * 100 + window[1][1];
    const inside = from <= to ? today >= from && today <= to : today >= from || today <= to;
    if (inside) return { window, year: from > to && today <= to ? now.getFullYear() - 1 : now.getFullYear() };
  }
  return null;
}

function isActive(data, season) {
  const mode = data.Over[season.Key];
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return naturalWindow(season) !== null;
}

function daysUntilOpen(season) {
  const now = new Date();
  let best = null;
  for (const window of season.Windows || []) {
    for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
      const stamp = new Date(year, window[0][0] - 1, window[0][1]).getTime();
      if (stamp > now.getTime() && (best === null || stamp < best)) best = stamp;
    }
  }
  return best === null ? null : Math.max(1, Math.ceil((best - now.getTime()) / 86400000));
}

// The season that sells a case or capsule, or null.
function ownerOf(loaded, kind, key) {
  const field = kind === 'Capsule' ? 'Capsules' : kind === 'Package' ? 'Packages' : 'Cases';
  return seasonsOf(loaded).List.find((season) => (season[field] || []).includes(key)) || null;
}

// Gloves cases share the stock of their gun case.
function limitKey(loaded, caseKey, caseDef) {
  const cases = limitedOf(loaded).Cases;
  if (cases[caseKey]) return caseKey;
  if (caseDef && caseDef.PairSet && cases[caseDef.PairSet]) return caseDef.PairSet;
  return null;
}

function stockOf(loaded, data, key) {
  const def = limitedOf(loaded).Cases[key];
  if (data.Stock[key] === undefined) data.Stock[key] = def.Max;
  return Math.min(data.Stock[key], def.Max);
}

function restockText(loaded, data, key) {
  const def = limitedOf(loaded).Cases[key];
  if (def && def.RestockMinutes && data.Next[key]) return `restocks in ${shared.duration(data.Next[key] - Date.now() / 1000)}`;
  if (def && def.Season) return 'refills when the season opens';
  return 'no restock';
}

// Timed restocks and season refills. Only the owner of limited.json runs this
// (the bot while the script is offline). Returns true if something changed.
function maintain(loaded, data) {
  let changed = false;
  const S = seasonsOf(loaded);
  const L = limitedOf(loaded);
  const now = Math.floor(Date.now() / 1000);
  if (S.Enabled) {
    for (const season of S.List) {
      if (!isActive(data, season)) continue;
      const natural = naturalWindow(season);
      const id = natural ? `${season.Key}:${natural.year}:${natural.window[0][0]}` : `${season.Key}:manual`;
      if (data.Windows[season.Key] !== id) {
        data.Windows[season.Key] = id;
        for (const [caseKey, def] of Object.entries(L.Cases)) if (def.Season === season.Key) data.Stock[caseKey] = def.Max;
        changed = true;
      }
    }
  }
  if (L.Enabled) {
    for (const [key, def] of Object.entries(L.Cases)) {
      if (!def.RestockMinutes) continue;
      if (!data.Next[key]) {
        data.Next[key] = now + def.RestockMinutes * 60;
        changed = true;
      }
      if (now >= data.Next[key]) {
        data.Stock[key] = def.Max;
        data.Next[key] = now + def.RestockMinutes * 60;
        changed = true;
      }
    }
  }
  return changed;
}

// The file, brought up to date if the bot owns it right now.
function current(loaded) {
  const data = load();
  if (shared.standalone() && maintain(loaded, data)) save(data);
  return data;
}

// Is this case or capsule on sale by the calendar? -> null, or why not.
function seasonBlock(loaded, kind, key, def) {
  const S = seasonsOf(loaded);
  const season = ownerOf(loaded, kind, key);
  if (!season || !S.Enabled || isActive(load(), season)) return null;
  const days = daysUntilOpen(season);
  return `${season.Emoji} ${def.Name} is only sold during ${season.Name} (${windowsText(season)}).${days ? ` Opens in ${days} ${days === 1 ? 'day' : 'days'}.` : ''}`;
}

// A case with limited stock (the stock itself is shared state).
const isLimited = (loaded, caseKey, caseDef) => limitedOf(loaded).Enabled && limitKey(loaded, caseKey, caseDef) !== null;

// Can `count` of this case be bought right now? -> null, or why not.
function caseBlock(loaded, caseKey, caseDef, count) {
  const season = seasonBlock(loaded, 'Case', caseKey, caseDef);
  if (season) return season;
  if (!isLimited(loaded, caseKey, caseDef)) return null;
  const data = current(loaded);
  const key = limitKey(loaded, caseKey, caseDef);
  const left = stockOf(loaded, data, key);
  if (left >= count) return null;
  return left <= 0 ? `${caseDef.Name} is sold out! It ${restockText(loaded, data, key)}.` : `Only ${left} ${caseDef.Name} left (you asked for ${count}). It ${restockText(loaded, data, key)}.`;
}

// Takes `count` out of the stock after a purchase. Returns a note for the reply.
function consume(loaded, caseKey, caseDef, count) {
  if (!isLimited(loaded, caseKey, caseDef)) return '';
  const data = current(loaded);
  const key = limitKey(loaded, caseKey, caseDef);
  data.Stock[key] = Math.max(0, stockOf(loaded, data, key) - count);
  save(data);
  if (data.Stock[key] === 0) return `\n📦 ${caseDef.Name} just SOLD OUT! It ${restockText(loaded, data, key)}.`;
  if (data.Stock[key] <= Math.max(3, Math.floor(limitedOf(loaded).Cases[key].Max * 0.05))) return `\n⚠️ Only ${data.Stock[key]} ${caseDef.Name} left!`;
  return '';
}

// Cases or capsules that are on sale by the calendar (stock is not checked).
function onSale(loaded, kind, keys, defs) {
  return keys.filter((key) => defs[key] && !seasonBlock(loaded, kind, key, defs[key]));
}

// Fixed-supply skins (Config.ContrabandItems in the script), same rules as the
// script: numbered against a cap, then Contraband.
const contraDef = (name) => {
  const loaded = require('../core/gamedata').get();
  const def = loaded && loaded.ContrabandItems && loaded.ContrabandItems[name];
  return def ? { loaded, def } : null;
};
const capped = (data, name, def) => def.Retired === true || (data.Minted[name] || 0) >= def.Cap;

function applyContraband(item) {
  const found = item && !item.Contraband && contraDef(item.Name);
  if (!found) return;
  const { loaded, def } = found;
  const data = load();
  const soldOut = limitedOf(loaded).Enabled && limitedOf(loaded).Cases[def.CaseKey] && stockOf(loaded, data, def.CaseKey) <= 0;
  if (!capped(data, item.Name, def) && !soldOut) return;
  Object.assign(item, { Contraband: true, RarityName: def.RarityName, Emoji: def.Emoji, Value: Math.floor(item.Value * def.ValueMult) });
}

function onAdd(item) {
  const found = item && contraDef(item.Name);
  if (!found) return;
  const { def } = found;
  if (!item.Serial && !item.Contraband) {
    const data = load();
    if (capped(data, item.Name, def)) {
      item.Name = def.Replacement;
      return;
    }
    data.Minted[item.Name] = (data.Minted[item.Name] || 0) + 1;
    item.Serial = data.Minted[item.Name];
    save(data);
  }
  applyContraband(item);
}

store.setItemHooks({ onAdd, apply: applyContraband });

// What the #seasons board shows: { running, selling, limited, contraband, upcoming }.
function board(loaded) {
  const S = seasonsOf(loaded);
  if (S.List.length === 0) return null;
  const data = current(loaded);
  const view = { running: [], selling: [], limited: [], contraband: [], upcoming: [] };
  const price = (def) => (def.Price ? ` (${Number(def.Price).toLocaleString('en-US')} coins)` : '');
  const unix = (point, addDay) => {
    const now = new Date();
    let date = new Date(now.getFullYear(), point[0] - 1, point[1] + addDay);
    if (date.getTime() <= now.getTime()) date = new Date(now.getFullYear() + 1, point[0] - 1, point[1] + addDay);
    return Math.floor(date.getTime() / 1000);
  };
  const upcoming = [];
  for (const season of S.List) {
    if (S.Enabled && !isActive(data, season)) {
      const starts = (season.Windows || []).map((w) => unix(w[0], 0)).sort((a, b) => a - b)[0];
      if (starts && data.Over[season.Key] !== 'off') upcoming.push([starts, `${season.Emoji} **${season.Name}** (${windowsText(season)}) opens <t:${starts}:R>`]);
      continue;
    }
    const natural = naturalWindow(season);
    const ends = !S.Enabled ? '' : natural ? `, ends <t:${unix(natural.window[1], 1)}:R>` : ', opened by the host';
    view.running.push(`${season.Emoji} **${season.Name}**${ends}`);
    const groups = [
      ['Case', season.Cases, loaded.Cases],
      ['Capsule', season.Capsules, (loaded.Stickers || {}).Capsules],
      ['Package', season.Packages, (loaded.Souvenir || {}).Packages],
    ];
    for (const [kind, keys, defs] of groups) {
      for (const key of keys || []) {
        const def = (defs || {})[key];
        if (def) view.selling.push(`${season.Emoji} ${kind}: **${def.Name}** \`${key}\`${price(def)}`);
      }
    }
  }
  view.upcoming = upcoming.sort((a, b) => a[0] - b[0]).slice(0, 8).map((entry) => entry[1]);
  const L = limitedOf(loaded);
  if (L.Enabled) {
    for (const key of Object.keys(L.Cases).sort()) {
      const def = loaded.Cases[key];
      if (!def || seasonBlock(loaded, 'Case', key, def)) continue;
      const left = stockOf(loaded, data, key);
      const restock = L.Cases[key].RestockMinutes && data.Next[key] ? `restocks <t:${Math.floor(data.Next[key])}:R>` : restockText(loaded, data, key);
      view.limited.push(`**${def.Name}** \`${key}\`${price(def)}: ${left > 0 ? `${left}/${L.Cases[key].Max} left` : 'SOLD OUT'}, ${restock}`);
    }
  }
  for (const [name, def] of Object.entries(loaded.ContrabandItems || {})) {
    const minted = data.Minted[name] || 0;
    view.contraband.push(capped(data, name, def) ? `**${name}**: ${def.RarityName}, no longer obtainable` : `**${name}**: ${Math.max(0, def.Cap - minted)} of ${def.Cap} left to unbox`);
  }
  return view;
}

function register({ add }) {
  const { SlashCommandBuilder } = require('discord.js');
  const game = require('../core/gamedata');

  add(new SlashCommandBuilder().setName('seasons').setDescription('Which seasons are running and what is on sale'), async (interaction) => {
    const loaded = game.get();
    const S = seasonsOf(loaded);
    if (S.List.length === 0) return interaction.reply({ content: '🗓️ The season data is not available yet. Run `!exportbot` in the script.', flags: 64 });
    const data = current(loaded);
    const names = (season) => [
      ...(season.Cases || []).map((key) => (loaded.Cases[key] || {}).Name),
      ...(season.Capsules || []).map((key) => ((loaded.Stickers.Capsules || {})[key] || {}).Name),
      ...(season.Packages || []).map((key) => (((loaded.Souvenir || {}).Packages || {})[key] || {}).Name),
    ].filter(Boolean);
    const selling = [];
    const lines = S.List.map((season) => {
      let state;
      if (!S.Enabled || isActive(data, season)) {
        const natural = naturalWindow(season);
        state = natural ? `ON until ${dateText(natural.window[1])}` : 'ON (host override)';
        selling.push(...names(season));
      } else {
        const days = daysUntilOpen(season);
        state = days ? `opens in ${days}d` : 'off';
      }
      return `${season.Emoji} **${season.Name}** (${windowsText(season)}): ${state}`;
    });
    return interaction.reply(`🗓️ **Seasons**\n${lines.join('\n')}\n🛒 ${selling.length ? `Seasonal items on sale now: ${selling.join(', ')}` : 'No seasonal items on sale right now.'}`);
  });

  // /event: the random luck and XP boosts and the weekend event (the script's !event).
  add(new SlashCommandBuilder().setName('event').setDescription('Boosts and events running right now: luck, XP, weekend, seasons'), async (interaction) => {
    const loaded = game.get();
    const now = require('../core/events').status();
    const data = load();
    const mayor = require('../core/mayor').mayor();
    const S = seasonsOf(loaded);
    const running = S.List.filter((season) => S.Enabled && isActive(data, season)).map((season) => `${season.Emoji} ${season.Name}`);
    const lines = [
      now.luck ? `🍀 **Luck boost:** +${now.luck.value} lucky roll${now.luck.value === 1 ? '' : 's'} on cases, capsules, pulls and promotions, ${shared.duration(now.luck.left)} left` : '🍀 Luck boost: not running',
      now.xp ? `✨ **XP boost:** ${now.xp.value}x crime and hunter XP and work shifts, ${shared.duration(now.xp.left)} left` : '✨ XP boost: not running',
      now.weekend ? `🎉 **Weekend event:** winnings are multiplied${now.weekend}` : '🎉 Weekend event: not running',
      `🏛️ Mayor: ${mayor.def.emoji} ${mayor.def.name} (${shared.duration(mayor.endsAt - Date.now() / 1000)} left): ${mayor.def.perks.join(' | ')} (see \`/mayor\`)`,
      `🗓️ Seasons: ${running.length ? running.join(', ') : 'none right now'} (see \`/store seasons\`)`,
    ];
    return interaction.reply(`${lines.join('\n')}\nLuck and XP boosts start by themselves at random times.`);
  });

  add(new SlashCommandBuilder().setName('supply').setDescription('Cases with limited stock and their restock timers'), async (interaction) => {
    const loaded = game.get();
    const L = limitedOf(loaded);
    const keys = Object.keys(L.Cases).sort().filter((key) => loaded.Cases[key] && !seasonBlock(loaded, 'Case', key, loaded.Cases[key]));
    if (!L.Enabled || keys.length === 0) return interaction.reply({ content: '📦 No limited cases are on sale right now.', flags: 64 });
    const data = current(loaded);
    const lines = keys.map((key) => `\`${key}\` ${loaded.Cases[key].Name}: ${stockOf(loaded, data, key)}/${L.Cases[key].Max} (${restockText(loaded, data, key)})`);
    return interaction.reply(`📦 **Limited stock**\n${lines.join('\n')}\nGloves cases share the stock of their gun case.${shared.standalone() ? '' : ' Numbers can be up to 10 minutes old while the Roblox script is running.'}`);
  });
}

module.exports = Object.assign(register, { board, seasonBlock, caseBlock, consume, isLimited, onSale });
