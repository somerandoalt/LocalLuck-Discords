'use strict';
// A port of the script's CS-style pattern engine (Games/Cases.lua), so a paint
// seed means exactly the same tier in Discord as in the Roblox script. The
// config (finishes, tiers, curated seeds) comes from the script's botdata.json.

const crypto = require('crypto');

const MOD = 2147483647;

function stringHash(text) {
  let hash = 5381;
  for (const byte of Buffer.from(text, 'utf8')) hash = (hash * 33 + byte) % MOD;
  return hash;
}

// Arithmetic only, every product stays far below 2^53 (same as the Lua code).
function scoreOf(seed, salt) {
  let x = (salt + seed * 7919 + 1) % MOD;
  for (let round = 1; round <= 4; round += 1) {
    x = (x * 48271 + seed * 104729 + round) % MOD;
    x = ((x % 65521) * (Math.floor(x / 65521) + 7) + seed + salt) % MOD;
  }
  return x / MOD;
}

function create(config) {
  const seedMax = config.SeedMax;
  const index = new Map();
  for (const def of config.Finishes) {
    for (const name of def.Names) index.set(name, def);
  }
  const cache = new Map();

  // "★ Karambit | Case Hardened" -> { def, weapon: "karambit" }
  function defFor(itemName) {
    if (typeof itemName !== 'string') return null;
    const match = /^(.*?)\s*\|\s*(.+)$/.exec(itemName);
    if (!match) return null;
    const def = index.get(match[2].toLowerCase());
    if (!def) return null;
    return { def, weapon: match[1].replace(/^★\s*/, '').toLowerCase() };
  }

  function curatedFor(def, weapon) {
    const lists = (config.Curated || {})[def.Key];
    if (!lists) return [];
    return lists[weapon] || lists['*'] || [];
  }

  function build(def, weapon) {
    const cacheKey = `${def.Key}/${weapon}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);

    const salt = stringHash(cacheKey);
    const tiers = def.Tiers;
    const curated = curatedFor(def, weapon);
    const curatedSet = new Set();
    const tierOf = new Array(seedMax + 1).fill(-1);
    const rankOf = new Array(seedMax + 1).fill(0);
    const counts = tiers.map(() => 0);

    for (const seed of curated) curatedSet.add(seed);

    tiers.forEach((tier, i) => {
      if (tier.Curated) {
        for (const seed of curated) {
          tierOf[seed] = i;
          rankOf[seed] = 0;
          counts[i] += 1;
        }
      }
    });

    tiers.forEach((tier, i) => {
      if (tier.Seeds) {
        for (const seed of tier.Seeds) {
          if (!curatedSet.has(seed)) {
            curatedSet.add(seed);
            tierOf[seed] = i;
            rankOf[seed] = 0;
            counts[i] += 1;
          }
        }
      }
    });

    const list = [];
    for (let seed = 0; seed <= seedMax; seed += 1) {
      if (!curatedSet.has(seed)) list.push({ seed, score: scoreOf(seed, salt) });
    }
    list.sort((a, b) => (a.score !== b.score ? b.score - a.score : a.seed - b.seed));

    let lastIndex = -1;
    tiers.forEach((tier, i) => {
      if (!tier.Curated && !tier.Seeds) lastIndex = i;
    });

    let cursor = 1; // Lua positions are 1-based and RankOf stores them
    tiers.forEach((tier, i) => {
      if (tier.Curated || tier.Seeds) return;
      let take = list.length - cursor + 1;
      if (i !== lastIndex) take = Math.min(take, Math.max(1, Math.floor(tier.Share * list.length + 0.5)));
      for (let position = cursor; position < cursor + take; position += 1) {
        const { seed } = list[position - 1];
        tierOf[seed] = i;
        rankOf[seed] = position;
        counts[i] += 1;
      }
      cursor += take;
    });

    const total = seedMax + 1;
    let mean = 0;
    tiers.forEach((tier, i) => {
      mean += (counts[i] * tier.Mult) / total;
    });
    const factor = config.MeanTarget / mean;
    const mults = tiers.map((tier) => tier.Mult * factor);

    const built = { def, weapon, tierOf, rankOf, counts, mults, ranked: list.length, curated };
    cache.set(cacheKey, built);
    return built;
  }

  function describe(def, weapon, seed) {
    const built = build(def, weapon);
    const i = built.tierOf[seed];
    const tier = def.Tiers[i];
    const info = {
      Seed: seed,
      TierIndex: i,
      TierName: tier.Name,
      Emoji: tier.Emoji,
      Mult: built.mults[i],
      Special: tier.Special === true,
      Kind: def.Kind,
    };
    if (def.Kind === 'fade') {
      const rank = built.rankOf[seed];
      const fraction = rank <= 0 ? 0 : (rank - 1) / Math.max(1, built.ranked - 1);
      info.Percent = 80 + 20 * (1 - fraction) ** 2.2;
    }
    return info;
  }

  // A new random seed for an item name, or null if the finish has no patterns.
  // `forcedSeed` picks a seed; `wantGem` picks a random seed from a "gem" tier.
  function roll(itemName, forcedSeed, wantGem) {
    const found = defFor(itemName);
    if (!found) return null;
    let seed = crypto.randomInt(0, seedMax + 1);
    if (Number.isInteger(forcedSeed) && forcedSeed >= 0 && forcedSeed <= seedMax) {
      seed = forcedSeed;
    } else if (wantGem) {
      const built = build(found.def, found.weapon);
      const gems = [];
      for (let s = 0; s <= seedMax; s += 1) {
        if (/gem/i.test(found.def.Tiers[built.tierOf[s]].Name)) gems.push(s);
      }
      if (gems.length > 0) seed = gems[crypto.randomInt(0, gems.length)];
    }
    return describe(found.def, found.weapon, seed);
  }

  // Pattern info for a stored item (needs item.Seed), or null.
  function info(item) {
    if (!item || typeof item.Seed !== 'number') return null;
    const found = defFor(item.Name);
    if (!found) return null;
    return describe(found.def, found.weapon, Math.max(0, Math.min(seedMax, Math.floor(item.Seed))));
  }

  // "Blue Gem #387" or "Fade 94.2% #112"
  function label(patternInfo) {
    if (patternInfo.Percent !== undefined) return `${patternInfo.TierName} ${patternInfo.Percent.toFixed(1)}% #${patternInfo.Seed}`;
    return `${patternInfo.TierName} #${patternInfo.Seed}`;
  }

  return { roll, info, label };
}

module.exports = { create };
