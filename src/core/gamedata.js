'use strict';
// Case and sticker data. The Roblox script writes botdata.json (next to the
// players folder) when it starts and every 10 minutes, because its case lists
// and prices live in Lua. This module reads it and does the same rolls.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const patterns = require('./patterns');

const FILE = process.env.BOTDATA_FILE
  ? path.resolve(process.env.BOTDATA_FILE)
  : path.join(store.PLAYERS_DIR, '..', 'botdata.json');

let cache = null;
let stamp = 0;

// The latest game data, or null if the script has not exported it yet.
function get() {
  try {
    const stat = fs.statSync(FILE);
    if (!cache || stat.mtimeMs !== stamp) {
      cache = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      stamp = stat.mtimeMs;
    }
  } catch (error) {
    // keep the last good copy, if any
  }
  return cache;
}

let engineFor = null;
let engine = null;

function patternEngine(data) {
  if (!data || !data.Patterns) return null;
  if (engineFor !== data) {
    engine = patterns.create(data.Patterns);
    engineFor = data;
  }
  return engine;
}

function random() {
  // randomInt's range must be below 2^48, so use 2^40 (plenty of precision).
  return crypto.randomInt(0, 2 ** 40) / 2 ** 40;
}

function uniform(low, high) {
  return low + random() * (high - low);
}

function pick(list) {
  return list[crypto.randomInt(0, list.length)];
}

function weighted(list) {
  const total = list.reduce((sum, entry) => sum + entry.Weight, 0);
  let roll = random() * total;
  for (const entry of list) {
    roll -= entry.Weight;
    if (roll < 0) return entry;
  }
  return list[list.length - 1];
}

function matches(query, key, def) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return false;
  if (key === q || key.startsWith(q)) return true;
  if (String(def.Name).toLowerCase().replace(/[^a-z0-9 ]/g, '').startsWith(q)) return true;
  return (def.Aliases || []).some((alias) => alias === q || alias.startsWith(q));
}

function findCase(data, query) {
  for (const key of data.CaseOrder) {
    const def = data.Cases[key];
    if (def && matches(query, key, def)) return { key, def };
  }
  return null;
}

function findCapsule(data, query) {
  for (const key of data.Stickers.Order) {
    const def = data.Stickers.Capsules[key];
    if (def && matches(query, key, def)) return { key, def };
  }
  return null;
}

// Same formula as the script's rollCaseItem, including the pattern seed and tier.
// `forced` is a rigged roll from the script: { Rarity, StatTrak, Wear (abbr), Name, Seed, Gem }.
function rollCaseItem(data, caseDef, forced) {
  let rarity = weighted(data.Rarities);
  if (forced && forced.Rarity) {
    rarity = data.Rarities.find((entry) => entry.Key === forced.Rarity && (caseDef.Items[entry.Key] || []).length > 0) || rarity;
  }
  let pool = caseDef.Items[rarity.Key];
  if (forced && forced.Name) {
    const wanted = String(forced.Name).toLowerCase();
    const inRarity = pool.filter((entry) => entry.toLowerCase().includes(wanted));
    if (inRarity.length > 0) {
      pool = inRarity;
    } else {
      // Nothing of that rarity has the name: look through the whole case.
      for (const entry of data.Rarities) {
        const matches = (caseDef.Items[entry.Key] || []).filter((n) => n.toLowerCase().includes(wanted));
        if (matches.length > 0 && !(forced.Rarity && entry.Key !== forced.Rarity)) {
          rarity = entry;
          pool = matches;
          break;
        }
      }
    }
  }
  const name = pick(pool);
  let wear = weighted(data.Wears);
  if (forced && forced.Wear) wear = data.Wears.find((entry) => entry.Abbr === forced.Wear) || wear;
  const statTrak = forced && forced.StatTrak ? true : random() < data.StatTrakChance;
  let value = caseDef.Price * rarity.ValueMult * wear.Mult * uniform(0.9, 1.15);
  if (statTrak) value *= data.StatTrakMultiplier;
  const item = {
    Name: name,
    RarityKey: rarity.Key,
    RarityName: rarity.Name,
    Emoji: rarity.Emoji,
    Wear: wear.Name,
    WearAbbr: wear.Abbr,
    StatTrak: statTrak,
    CaseName: caseDef.Name,
    Special: false,
  };
  // Pattern (Blue Gem, Phase 2, Fade %...) exactly as the script would assign it.
  const engine = patternEngine(data);
  const pattern = engine ? engine.roll(name, forced && forced.Seed, forced && forced.Gem) : null;
  if (pattern) {
    item.Seed = pattern.Seed;
    item.Special = pattern.Special;
    value *= pattern.Mult;
  }
  item.Value = Math.max(1, Math.floor(value + 0.5));
  return item;
}

// Pattern info for an item (tier name, seed, fade %), or null.
function patternOf(data, item) {
  const engine = patternEngine(data);
  return engine ? engine.info(item) : null;
}

function patternLabel(data, item) {
  const engine = patternEngine(data);
  const info = engine ? engine.info(item) : null;
  return info ? engine.label(info) : null;
}

function stickerFrom(data, rarityKey, name) {
  if (rarityKey === 'chase') {
    const chase = data.Stickers.Chase;
    return { Name: chase.Name, Emoji: chase.Emoji, RarityKey: 'chase', RarityName: chase.RarityName, ValueMult: chase.ValueMult, SellValue: chase.SellValue };
  }
  if (rarityKey === 'titan') {
    const titan = data.Stickers.Titan;
    return { Name: titan.Name, Emoji: titan.Emoji, RarityKey: 'titan', RarityName: 'Titan Holo', ValueMult: titan.ValueMult, SellValue: titan.SellValue };
  }
  const rarity = data.Stickers.Rarities.find((entry) => entry.Key === rarityKey);
  return { Name: name, Emoji: rarity.Emoji, RarityKey: rarity.Key, RarityName: rarity.Name, ValueMult: rarity.ValueMult, SellValue: rarity.SellValue };
}

// `forced` is a rigged roll from the script: { Rarity (or "titan"), Name }.
function rollSticker(data, key, capsule, forced) {
  if (forced && forced.Rarity === 'titan') return stickerFrom(data, 'titan');
  if (forced && forced.Rarity === 'chase' && data.Stickers.Chase) return stickerFrom(data, 'chase');
  const chase = data.Stickers.Chase;
  if (!forced && chase && chase.Capsules && chase.Capsules[key] && random() < chase.Chance) return stickerFrom(data, 'chase');
  if (!forced && capsule.TitanChance && random() < capsule.TitanChance) return stickerFrom(data, 'titan');
  const pools = data.Stickers.Pools[key] || {};
  const rarities = data.Stickers.Rarities.filter((rarity) => (pools[rarity.Key] || []).length > 0);
  if (rarities.length === 0) return null;
  let rarity = weighted(rarities);
  if (forced && forced.Rarity) rarity = rarities.find((entry) => entry.Key === forced.Rarity) || rarity;
  let pool = pools[rarity.Key];
  if (forced && forced.Name) {
    const wanted = String(forced.Name).toLowerCase();
    const matches = pool.filter((entry) => entry.toLowerCase().includes(wanted));
    if (matches.length > 0) {
      pool = matches;
    } else if (!forced.Rarity) {
      for (const entry of rarities) {
        const found = pools[entry.Key].filter((n) => n.toLowerCase().includes(wanted));
        if (found.length > 0) {
          rarity = entry;
          pool = found;
          break;
        }
      }
    }
  }
  return stickerFrom(data, rarity.Key, pick(pool));
}

function stickerItem(sticker, capsule) {
  return {
    Name: sticker.Name,
    RarityKey: 'sticker',
    RarityName: sticker.RarityName,
    Emoji: sticker.Emoji,
    Wear: 'N/A',
    WearAbbr: 'N/A',
    StatTrak: false,
    Value: sticker.SellValue,
    CaseName: capsule.Name,
    Sticker: true,
    StickerName: sticker.Name,
    StickerRarity: sticker.RarityKey,
    StickerRarityName: sticker.RarityName,
    ValueMult: sticker.ValueMult,
  };
}

// Grades a Souvenir package really has skins for.
function souvenirGrades(S, pkg) {
  return S.Tiers.filter((tier) => (pkg.Items[tier.Key] || []).length > 0);
}

// Same formula as the script's rollSouvenir (Items/Packages.lua). `event` is an
// event entry or null (random). `forced` = { Rarity, Name, Wear } from the host's
// rigging. Returns null when the package has nothing that fits.
function rollSouvenir(data, pkg, event, forced) {
  const S = data.Souvenir;
  let tier;
  let name;
  if (forced) {
    const fragment = forced.Name ? String(forced.Name).toLowerCase() : null;
    const found = [];
    for (const candidate of souvenirGrades(S, pkg)) {
      if (forced.Rarity && forced.Rarity !== candidate.Key && forced.Rarity !== candidate.Base) continue;
      for (const itemName of pkg.Items[candidate.Key]) {
        if (!fragment || itemName.toLowerCase().includes(fragment)) found.push({ tier: candidate, name: itemName });
      }
    }
    if (found.length === 0) return null;
    ({ tier, name } = pick(found));
  } else {
    const grades = souvenirGrades(S, pkg);
    if (grades.length === 0) return null;
    tier = weighted(grades);
    name = pick(pkg.Items[tier.Key]);
  }
  let wear = weighted(data.Wears);
  if (forced && forced.Wear) wear = data.Wears.find((entry) => entry.Abbr === forced.Wear) || wear;
  const chosen = event || pick(S.Events);
  const stage = weighted(S.Stages);
  const first = crypto.randomInt(0, S.Teams.length);
  let second = crypto.randomInt(0, S.Teams.length - 1);
  if (second >= first) second += 1;
  let value =
    pkg.Price * tier.ValueMult * wear.Mult * uniform(0.9, 1.15) * S.ValueMult * stage.Mult * chosen.Mult * ((pkg.ItemMult && pkg.ItemMult[name]) || 1);
  const item = {
    Name: name,
    RarityKey: tier.Base,
    RarityName: tier.Name,
    Emoji: tier.Emoji,
    Wear: wear.Name,
    WearAbbr: wear.Abbr,
    StatTrak: false,
    CaseName: pkg.Name,
    Special: false,
    Souvenir: true,
    SouvenirEvent: chosen.Name,
    SouvenirStage: stage.Name,
    SouvenirTeams: `${S.Teams[first]} vs ${S.Teams[second]}`,
    SouvenirTier: tier.Key,
  };
  const engine = patternEngine(data);
  const pattern = engine ? engine.roll(name, null) : null;
  if (pattern) {
    item.Seed = pattern.Seed;
    item.Special = pattern.Special;
    value *= pattern.Mult;
  }
  item.Value = Math.max(1, Math.floor(value + 0.5));
  return item;
}

function findPackage(data, query) {
  const S = data.Souvenir;
  const wanted = String(query || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!S || !wanted) return null;
  for (const key of S.Order) {
    const def = S.Packages[key];
    if (!def) continue;
    const name = def.Name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (key === wanted || key.startsWith(wanted) || name.startsWith(wanted) || (def.Aliases || []).some((alias) => alias === wanted || alias.startsWith(wanted))) return { key, def };
  }
  return null;
}

// An event by key or alias, or by the start of its key when only one fits.
// -> { event } or { fits: [...] } when more than one fits.
function findEvent(data, query) {
  const wanted = String(query || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const list = (data.Souvenir && data.Souvenir.Events) || [];
  if (!wanted) return {};
  const exact = list.find((event) => event.Key === wanted || (event.Aliases || []).includes(wanted));
  if (exact) return { event: exact };
  const fits = list.filter((event) => event.Key.startsWith(wanted));
  return fits.length === 1 ? { event: fits[0] } : { fits };
}

module.exports = { get, findCase, findCapsule, rollCaseItem, rollSticker, stickerItem, patternOf, patternLabel, rollSouvenir, souvenirGrades, findPackage, findEvent };
