'use strict';
// Pictures for the shop and the dealership.
//  - Cars: a photo from Wikipedia (public page images), looked up once per car
//    and remembered in car-images.json next to the bot.
//  - Shop items: the item's emoji as a Twemoji picture.
// If a lookup fails the reply just goes out without a picture.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', '..', 'car-images.json');
const AGENT = 'LocalLuckDiscordBot/1.0 (game bot; page images only)';

// Wikipedia page titles that the car name alone would not find.
const TITLES = {
  'Ford Crown Victoria Interceptor': 'Ford Crown Victoria Police Interceptor',
  'Fiat 500': 'Fiat 500 (2007)',
  'Mini Cooper S': 'Mini Hatch',
  'Honda Civic Type R': 'Honda Civic Type R',
  'Ford Mustang GT': 'Ford Mustang (sixth generation)',
  'Dodge Charger R/T': 'Dodge Charger (LD)',
  'Chevrolet Camaro SS': 'Chevrolet Camaro (sixth generation)',
  'Jeep Wrangler Rubicon': 'Jeep Wrangler (JL)',
  'Ford F-150 Raptor': 'Ford F-Series (thirteenth generation)',
  'Tesla Model S Plaid': 'Tesla Model S',
  'BMW M3 Competition': 'BMW M3',
  'Chevrolet Corvette Z06': 'Chevrolet Corvette (C8)',
  'Audi R8 V10': 'Audi R8',
  'Mercedes-AMG G63': 'Mercedes-Benz G-Class',
  'Nissan GT-R Nismo': 'Nissan GT-R',
  'Porsche 911 Turbo S': 'Porsche 911 (992)',
  'Bentley Continental GT': 'Bentley Continental GT',
  'Lamborghini Huracan': 'Lamborghini Huracán',
  'Ferrari F8 Tributo': 'Ferrari F8 Tributo',
  'McLaren 720S': 'McLaren 720S',
  'Rolls-Royce Cullinan': 'Rolls-Royce Cullinan',
  'Lamborghini Aventador SVJ': 'Lamborghini Aventador',
  'Pagani Huayra': 'Pagani Huayra',
  'Bugatti Chiron': 'Bugatti Chiron',
  'Koenigsegg Jesko': 'Koenigsegg Jesko',
};

let cache = null;
let failures = 0;
const pending = new Map();

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (error) {
    cache = {};
  }
  return cache;
}

function remember(name, url) {
  load()[name] = { url, at: Date.now() };
  try {
    fs.writeFileSync(FILE, JSON.stringify(cache));
  } catch (error) {
    // Not fatal: it is looked up again next time.
  }
}

async function wiki(params) {
  const query = new URLSearchParams({ action: 'query', format: 'json', redirects: '1', prop: 'pageimages', piprop: 'thumbnail', pithumbsize: '640', ...params });
  const response = await fetch(`https://en.wikipedia.org/w/api.php?${query}`, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) return null;
  const json = await response.json();
  const pages = Object.values((json.query && json.query.pages) || {});
  const withImage = pages.filter((page) => page.thumbnail && page.thumbnail.source).sort((a, b) => (a.index || 0) - (b.index || 0));
  return withImage.length ? withImage[0].thumbnail.source : null;
}

// Wikipedia pages for the cosmetic shop items (the names alone would not find them).
const SHOP_TITLES = {
  'Golden Crown': 'Imperial State Crown',
  'Diamond Scepter': "Sovereign's Sceptre with Cross",
  'Platinum Yacht': 'Eclipse (yacht)',
  'Private Island': 'Necker Island',
  'Space Station': 'International Space Station',
  'Golden Toilet': 'America (toilet)',
  'Planet': 'Jupiter',
  'Galaxy': 'Andromeda Galaxy',
  'Universe': 'Hubble Ultra-Deep Field',
};

async function lookup(name) {
  let url = await wiki({ titles: TITLES[name] || name });
  if (!url) url = await wiki({ generator: 'search', gsrsearch: `${name} car`, gsrlimit: '3' });
  return url;
}

async function lookupShop(name) {
  let url = await wiki({ titles: SHOP_TITLES[name] || name });
  if (!url) url = await wiki({ generator: 'search', gsrsearch: name, gsrlimit: '3' });
  return url;
}

// Resolves to a picture URL or null. Waits at most `limit` ms (the lookup keeps
// going in the background and is saved for next time).
async function cached(key, finder, limit) {
  const saved = load()[key];
  if (saved && (saved.url || Date.now() - saved.at < 24 * 3600 * 1000)) return saved.url;
  if (!pending.has(key)) {
    pending.set(
      key,
      finder()
        .then((url) => {
          remember(key, url || null);
          return url || null;
        })
        .catch((error) => {
          if (failures < 5) console.warn(`[images] could not look up "${key}": ${error.message}`);
          failures += 1;
          return null;
        })
        .finally(() => pending.delete(key)),
    );
  }
  return Promise.race([pending.get(key), new Promise((resolve) => setTimeout(() => resolve(null), limit))]);
}

// A picture that is already saved, or null. Never waits and never looks anything up.
const peek = (key) => {
  const saved = load()[key];
  return saved && saved.url ? saved.url : null;
};
const peekCar = (name) => peek(name);
const peekShop = (name) => peek(`shop:${name}`);

const car = (name, limit = 2000) => cached(name, () => lookup(name), limit);
const shop = (name, limit = 2000) => cached(`shop:${name}`, () => lookupShop(name), limit);

// The picture for an inventory item that is a car or a shop item, or null.
function forItem(item, limit = 2000) {
  if (!item) return Promise.resolve(null);
  if (item.Car || item.RarityName === 'Car') return car(item.Name, limit);
  if (item.CaseName === 'Shop' || item.RarityKey === 'shop') return shop(item.Name, limit);
  return Promise.resolve(null);
}

// Looks up every car and shop item picture once in the background (one at a time,
// politely), so the first /showcase or /dealership already has them. The game
// data may not be there yet, so it tries again later until it is.
function warm(getLoaded) {
  const run = async () => {
    const loaded = getLoaded();
    if (!loaded || !loaded.Dealership || !loaded.Shop) return setTimeout(run, 10 * 60 * 1000).unref();
    const jobs = [
      ...((loaded.Dealership.Cars || []).map((entry) => () => car(entry.Name, 15000))),
      ...((loaded.Shop.Items || []).map((entry) => () => shop(entry.Name, 15000))),
    ];
    for (const job of jobs) {
      await job().catch(() => null);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return null;
  };
  setTimeout(run, 20000).unref();
}

// Twemoji picture of an emoji (72x72 PNG).
function emoji(text) {
  const points = [...String(text || '')].map((c) => c.codePointAt(0).toString(16)).filter((cp) => cp !== 'fe0f');
  return points.length ? `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${points.join('-')}.png` : null;
}

module.exports = { peekCar, peekShop, car, shop, forItem, warm, emoji };
