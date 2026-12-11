'use strict';
// Skin images for Discord embeds. Uses the public ByMykel CSGO-API dataset
// (one entry per skin, wear, StatTrak and Doppler phase, each with an image URL),
// downloaded once and cached next to the bot. If anything fails, items simply
// show without an image.

const fs = require('fs');
const path = require('path');

const SOURCE = process.env.SKIN_IMAGE_DATA_URL
  || 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/skins_not_grouped.json';
const CACHE = path.join(__dirname, '..', '..', 'skin-images.json');
const MAX_AGE = 7 * 24 * 3600 * 1000;

let index = null; // Map of lowercase name -> [{ phase, image }]
let loading = null;

function normalize(text) {
  return String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const WEARS = ['factory new', 'minimal wear', 'field-tested', 'well-worn', 'battle-scarred'];
const bases = new Map(); // skin without wear / StatTrak -> [{ wear, phase, image }]
const byModel = new Map(); // weapon or glove model -> [skin names in bases]

// The script has items that do not exist in CS (made-up guns like "Rifle | Neon Vein", Field
// Gloves, Tactical Knife...). They get a stand-in real model; which skin of it is
// picked by the item's name, so the same item always shows the same picture.
const STAND_INS = {
  rifle: ['AK-47', 'M4A4', 'M4A1-S', 'FAMAS', 'Galil AR', 'SG 553', 'AUG'],
  sniper: ['AWP', 'SSG 08', 'SCAR-20', 'G3SG1'],
  pistol: ['Desert Eagle', 'USP-S', 'Glock-18', 'Five-SeveN', 'P250', 'CZ75-Auto', 'Tec-9'],
  smg: ['MP9', 'MP7', 'P90', 'UMP-45', 'MAC-10', 'PP-Bizon'],
  shotgun: ['Nova', 'XM1014', 'MAG-7', 'Sawed-Off'],
  'field gloves': ['Specialist Gloves', 'Sport Gloves', 'Driver Gloves'],
  'tactical knife': ['Survival Knife', 'Nomad Knife', 'Paracord Knife'],
  'ember blade': ['Flip Knife', 'Falchion Knife', 'Gut Knife'],
};

function hash(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}

function build(list) {
  const map = new Map();
  bases.clear();
  byModel.clear();
  for (const entry of list) {
    if (!entry || !entry.name || !entry.image) continue;
    const key = normalize(entry.name);
    if (!map.has(key)) map.set(key, []);
    const phase = entry.phase ? normalize(entry.phase) : null;
    map.get(key).push({ phase, image: entry.image });

    // Some combinations the game rolls do not exist in CS (Fade in Field-Tested,
    // StatTrak gloves...). Keep every skin by its bare name for a close match.
    const match = /^(.*?)(?:\s*\(([^)]+)\))?$/.exec(key);
    const bare = match[1].replace('stattrak™ ', '').replace('souvenir ', '');
    if (!bases.has(bare)) {
      bases.set(bare, []);
      const model = bare.split(' | ')[0];
      if (!byModel.has(model)) byModel.set(model, []);
      byModel.get(model).push(bare);
    }
    bases.get(bare).push({ wear: match[2] || null, phase, image: entry.image });
  }
  return map;
}

async function load() {
  if (index) return index;
  if (loading) return loading;
  loading = (async () => {
    try {
      let list = null;
      try {
        const stat = fs.statSync(CACHE);
        if (Date.now() - stat.mtimeMs < MAX_AGE) list = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
      } catch (error) {
        // no cache yet
      }
      if (!list) {
        const response = await fetch(SOURCE);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const full = await response.json();
        list = full.map((e) => ({ name: e.name, image: e.image, phase: e.phase || null }));
        fs.writeFileSync(CACHE, JSON.stringify(list));
      }
      index = build(list);
    } catch (error) {
      console.warn('[images] could not load skin images:', error.message);
      try {
        index = build(JSON.parse(fs.readFileSync(CACHE, 'utf8')));
      } catch (inner) {
        index = new Map();
      }
    }
    loading = null;
    return index;
  })();
  return loading;
}

// Your own pictures: custom-images.json next to the bot, read on every use so
// edits apply without a restart. { "cases": { key or name: url }, "skins": { name: url } }
const CUSTOM = path.join(__dirname, '..', '..', 'custom-images.json');
const isUrl = (text) => typeof text === 'string' && /^https?:\/\/\S+$/i.test(text);

function custom(section, ...names) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(CUSTOM, 'utf8'))[section] || {};
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[images] custom-images.json could not be read:', error.message);
    return null;
  }
  const wanted = names.filter(Boolean).map(normalize);
  const found = Object.entries(data).find(([key, url]) => wanted.includes(normalize(key)) && isUrl(url));
  return found ? found[1] : null;
}

// Case pictures from the same public dataset, matched by the case's name.
const CRATES = process.env.CASE_IMAGE_DATA_URL
  || 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/crates.json';
let crates = null; // Promise of Map name -> image

function loadCrates() {
  if (!crates) {
    crates = fetch(CRATES)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((list) => new Map(list.filter((e) => e && e.name && e.image).map((e) => [normalize(e.name), e.image])))
      .catch((error) => {
        console.warn('[images] could not load case pictures:', error.message);
        crates = null; // try again next time
        return new Map();
      });
  }
  return crates;
}

// Picture URL for a case, or null: your own file, then the script's Image, then
// the real CS case of the same name.
async function caseImage(key, def) {
  const own = custom('cases', key, def.Name);
  if (own) return own;
  if (isUrl(def.Image)) return def.Image;
  return (await loadCrates()).get(normalize(def.Name)) || null;
}

// Image URL for an inventory item, or null. `tierName` picks Doppler phases.
async function imageFor(item, tierName) {
  if (!item) return null;
  const own = custom('skins', item.Name);
  if (own) return own;
  if (item.Sticker) return null;
  const map = await load();
  const base = String(item.Name || '');
  const wear = item.Wear && item.Wear !== 'N/A' ? ` (${item.Wear})` : '';
  const star = base.startsWith('★') ? '★ ' : '';
  const bare = base.replace(/^★\s*/, '');
  const names = [];
  if (item.StatTrak) names.push(`${star}StatTrak™ ${bare}${wear}`);
  names.push(`${star}${bare}${wear}`);
  names.push(`${star}${bare}`);

  for (const name of names) {
    const entries = map.get(normalize(name));
    if (!entries || entries.length === 0) continue;
    if (tierName) {
      const wanted = normalize(tierName);
      const exact = entries.find((entry) => entry.phase === wanted);
      if (exact) return exact.image;
    }
    return entries[0].image;
  }

  // No exact match: use the same skin in the closest wear that exists.
  let close = bases.get(normalize(`${star}${bare}`));

  // Still nothing: a made-up skin or model. Use a real model (the same one for
  // gloves and knives, a stand-in for made-up ones) with a skin picked by name.
  if (!close || close.length === 0) {
    const model = normalize(bare.split(' | ')[0]);
    const standIns = STAND_INS[model];
    const chosen = standIns ? standIns[hash(base) % standIns.length] : bare.split(' | ')[0];
    const skins = [...(byModel.get(normalize(`${standIns && standIns[0].includes('Gloves') ? '★ ' : standIns && /Knife|Blade/.test(standIns[0]) ? '★ ' : star}${chosen}`)) || [])].sort();
    if (skins.length > 0) close = bases.get(skins[hash(`${base}|skin`) % skins.length]);
  }
  if (close && close.length > 0) {
    const want = WEARS.indexOf(normalize(item.Wear || ''));
    const wanted = tierName ? normalize(tierName) : null;
    const ranked = close
      .map((entry) => ({
        entry,
        score: (wanted && entry.phase === wanted ? 0 : 10) + (want < 0 || !entry.wear ? 0 : Math.abs(WEARS.indexOf(entry.wear) - want)),
      }))
      .sort((a, b) => a.score - b.score);
    return ranked[0].entry.image;
  }
  return null;
}

module.exports = { imageFor, caseImage, load };
