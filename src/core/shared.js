'use strict';
// Shared game state that lives in files next to the players folder: the lottery
// (inside settings.json) and taxes (tax.json). Both belong to whoever is running
// the game. While the Roblox script is online (it polls the bot every 3 seconds,
// so sync must be on) the script owns them and the bot hands the command to it.
// While the script is offline the bot reads and writes these files itself, and
// the script picks the changes up the next time it starts.

const fs = require('fs');
const path = require('path');
const store = require('./store');
const host = require('./host');

const FOLDER = path.join(store.PLAYERS_DIR, '..');
const SETTINGS = path.join(FOLDER, 'settings.json');
const TAX = path.join(FOLDER, 'tax.json');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return null;
  }
}

function writeJson(file, value) {
  const temp = `${file}.bot.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value));
  fs.renameSync(temp, file);
}

// True when the bot may run the shared games itself.
const standalone = () => !host.scriptOnline();

function compact(text, max = 1900) {
  return text.length > max ? `${text.slice(0, max - 10)}…` : text;
}

function duration(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

module.exports = { SETTINGS, TAX, readJson, writeJson, standalone, compact, duration };
