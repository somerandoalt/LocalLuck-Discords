'use strict';
// Short "animations" for the bot's games. Discord bots cannot send real GIFs of
// their own, so the reply is edited a few times (a spinning reel, a rolling wheel,
// a glowing case...) before the real result replaces it. The result is already
// decided before the animation starts; this is only the show.
//
// framesFor(commandName, user) returns the list of messages to show, or null.

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const many = (list, n, join = ' ') => Array.from({ length: n }, () => pick(list)).join(join);

const RARITY = ['🟦', '🟪', '🟣', '🟥', '🟨', '⬜'];
const SLOTS = ['🍒', '🍋', '🔔', '⭐', '7️⃣', '💎', '🍀'];
const FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
const SHINE = ['✨', '🌠', '💫', '⭐', '🌟'];

const reel = (a, b, c) => `┃ ${a} ┃ ${b} ┃ ${c} ┃`;

function slot(user) {
  const s = () => pick(SLOTS);
  return [
    `🎰 ${user} pulls the lever...\n${reel('❔', '❔', '❔')}`,
    `🎰 Spinning...\n${reel(s(), '🌀', '🌀')}`,
    `🎰 Spinning...\n${reel(s(), s(), '🌀')}`,
    `🎰 Almost...\n${reel(s(), s(), s())}`,
  ];
}

function wheel(user) {
  const n = () => `${pick(['🔴', '⚫', '🔴', '⚫', '🟢'])}${Math.floor(Math.random() * 37)}`;
  return [
    `🎡 ${user} places the bet... the wheel starts turning`,
    `🎡 ${n()} → ${n()} → ${n()} →`,
    `🎡 ${n()} → ${n()} → slowing down`,
    `🎡 The ball is dropping... ⚪`,
  ];
}

function crate(user, icon, what) {
  return [
    `${icon} ${user} is opening ${what}...`,
    `${icon} ${many(RARITY, 5)}`,
    `${icon} ${many(RARITY, 5)} ${pick(SHINE)}`,
    `${icon} ${pick(SHINE)} Something is glowing... ${pick(SHINE)}`,
  ];
}

const BY_COMMAND = {
  case: (user) => crate(user, '📦', 'the case'),
  package: (user) => crate(user, '🏆', 'the package'),
  sticker: (user) => crate(user, '🏷️', 'a sticker capsule'),
  pull: (user) => [
    `🌌 ${user} makes a wish...`,
    `🌌 ${many(SHINE, 5, '')} the sky is changing`,
    `🌠 A light streaks across the sky... ${many(RARITY, 3, '')}`,
    `🌠 ✨ It is landing... ✨`,
  ],
  spin: slot,
  flip: (user) => [`🪙 ${user} flips the coin...`, '🪙 ⤴️ it is in the air', '🌀 spinning, spinning...', '🪙 ⤵️ it lands...'],
  dice: (user) => [`🎲 ${user} shakes the dice...`, `🎲 ${many(FACES, 2)} rolling`, `🎲 ${many(FACES, 2)} still rolling`, '🎲 they stop...'],
  wheel,
};

const DELAY = 650;

// A set of frames, or null when this command has no animation.
function framesFor(commandName, user) {
  const make = BY_COMMAND[commandName];
  return make ? make(String(user)) : null;
}

module.exports = { framesFor, DELAY };
