'use strict';
// What the car you drive does for crime, same maths as the script's Dealership:
//   Getaway: extra chance on /rob.  Pursuit: extra chance on /track and /arrest.
//   Heat floor: stars of permanent wanted level from the illegal mods of the car
//   being driven.
// Works on a player's saved data (inventory items with a Car record).

const crypto = require('crypto');

const random = () => crypto.randomInt(0, 2 ** 40) / 2 ** 40;
const now = () => Math.floor(Date.now() / 1000);

const modsOf = (D, item) => D.Mods.filter((mod) => item.Car && item.Car.Mods && item.Car.Mods[mod.Key]);
const illegalCount = (D, item) => modsOf(D, item).filter((mod) => mod.Illegal).length;
const decayOf = (D, item, car) => modsOf(D, item).reduce((decay, mod) => decay * mod.Decay, car.Decay);
const modPrice = (D, car, mod) => Math.max(D.ModMinPrice, Math.floor(car.Price * mod.Rate));

function refresh(D, item, car) {
  if (!item.Car) item.Car = { Cond: 100, Stamp: now(), Mods: {} };
  const state = item.Car;
  state.Mods = state.Mods || {};
  const hours = Math.min(Math.max((now() - (state.Stamp || now())) / 3600, 0), D.MaxCatchUpHours);
  state.Stamp = now();
  state.Cond = Math.max(0, (typeof state.Cond === 'number' ? state.Cond : 100) - hours * decayOf(D, item, car));
  let value = car.Price * D.Resale * (0.5 + (0.5 * state.Cond) / 100);
  for (const mod of modsOf(D, item)) if (!mod.Illegal) value += modPrice(D, car, mod) * D.ModResale;
  item.Value = Math.max(1, Math.floor(value));
}

function carsOf(D, data) {
  const list = [];
  for (const item of data.Items || []) {
    if (item.RarityKey !== 'shop') continue;
    const car = D.Cars.find((entry) => entry.Name === item.Name);
    if (!car) continue;
    refresh(D, item, car);
    list.push({ item, car });
  }
  return list;
}

function effective(D, entry, kind) {
  let bonus = entry.car[kind];
  for (const mod of modsOf(D, entry.item)) bonus += mod[kind];
  return (bonus * entry.item.Car.Cond) / 100;
}

// The car being driven, or else the best one without illegal mods.
function activeEntry(D, list, kind) {
  const driven = list.find((entry) => entry.item.Car.Active);
  if (driven) return driven;
  let best = null;
  let bestBonus = 0;
  for (const entry of list) {
    if (illegalCount(D, entry.item) === 0) {
      const bonus = effective(D, entry, kind);
      if (bonus > bestBonus) {
        best = entry;
        bestBonus = bonus;
      }
    }
  }
  return best;
}

// kind is "Getaway" or "Pursuit". With use set this is a real job: the car wears
// and may break down (changes `data`, so call it inside a store edit).
// Returns { bonus, broke } where broke is the car's name after a breakdown.
function bonus(D, data, kind, use) {
  if (!D || !D.Enabled) return { bonus: 0 };
  const entry = activeEntry(D, carsOf(D, data), kind);
  if (!entry || entry.item.Car.Cond <= 0) return { bonus: 0 };
  const state = entry.item.Car;
  if (use) {
    let chance = 0;
    if (state.Cond < D.BreakdownBelow) chance = ((D.BreakdownBelow - state.Cond) / D.BreakdownBelow) * D.BreakdownChance;
    for (const mod of modsOf(D, entry.item)) chance += mod.Break || 0;
    state.Cond = Math.max(0, state.Cond - decayOf(D, entry.item, entry.car) * D.UseWearHours);
    if (random() < chance) {
      state.Cond = 0;
      refresh(D, entry.item, entry.car);
      return { bonus: 0, broke: entry.car.Name };
    }
  }
  return { bonus: Math.min(effective(D, entry, kind), kind === 'Getaway' ? D.MaxGetaway : D.MaxPursuit) };
}

// Stars of wanted level from the illegal mods of the car being driven. Read only.
function heatFloor(D, data) {
  if (!D || !D.Enabled) return 0;
  const copy = JSON.parse(JSON.stringify({ Items: (data.Items || []).filter((item) => item.Car) }));
  for (const entry of carsOf(D, copy)) {
    if (entry.item.Car.Active && entry.item.Car.Cond > 0) return illegalCount(D, entry.item) * D.HeatPerIllegal;
  }
  return 0;
}

module.exports = { bonus, heatFloor };
