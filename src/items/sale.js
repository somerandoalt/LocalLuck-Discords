'use strict';
// The daily sticker sale (the script's !stickersale): a few stickers with limited
// stock, new every day at 00:00 UTC. Rarer stickers show up less often and have
// less stock. The state is `Sale` in limited.json, shared with the script: while
// the script is online it owns it and the bot hands the command over.

const path = require('path');
const crypto = require('crypto');
const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const shared = require('../core/shared');
const play = require('../core/play');

const FILE = path.join(store.PLAYERS_DIR, '..', 'limited.json');
const today = () => Math.floor(Date.now() / 86400000);
const random = () => crypto.randomInt(0, 2 ** 40) / 2 ** 40;
const num = (value) => Math.floor(value).toLocaleString('en-US');

function details(loaded, rarity, name) {
  const S = loaded.Stickers;
  if (rarity === 'chase') return S.Chase ? { ...S.Chase } : null;
  if (rarity === 'titan') return S.Titan ? { ...S.Titan, RarityName: 'Titan Holo' } : null;
  const found = S.Rarities.find((entry) => entry.Key === rarity);
  return found ? { Name: name, Emoji: found.Emoji, RarityName: found.Name, ValueMult: found.ValueMult, SellValue: found.SellValue } : null;
}

function roll(loaded, Sale) {
  const names = {};
  const seen = new Set();
  for (const pools of Object.values(loaded.Stickers.Pools)) {
    for (const [rarity, pool] of Object.entries(pools)) {
      names[rarity] = names[rarity] || [];
      for (const name of pool) {
        if (!seen.has(name)) {
          seen.add(name);
          names[rarity].push(name);
        }
      }
    }
  }
  if (loaded.Stickers.Titan) names.titan = [loaded.Stickers.Titan.Name];
  if (loaded.Stickers.Chase) names.chase = [loaded.Stickers.Chase.Name];

  const items = [];
  for (let slot = 0; slot < Sale.Slots; slot += 1) {
    const choices = Sale.Rarities.filter((rarity) => (names[rarity.Key] || []).length > 0);
    if (choices.length === 0) break;
    let pick = random() * choices.reduce((sum, rarity) => sum + rarity.Weight, 0);
    const rarity = choices.find((entry) => (pick -= entry.Weight) < 0) || choices[choices.length - 1];
    const pool = names[rarity.Key];
    const [name] = pool.splice(Math.floor(random() * pool.length), 1);
    items.push({ Name: name, Rarity: rarity.Key, Price: rarity.Price, Stock: rarity.Stock, Left: rarity.Stock });
  }
  return { Day: today(), Items: items };
}

// Today's sale, or null if there is none to show yet.
function current(loaded) {
  const Sale = loaded && loaded.StickerSale;
  if (!Sale || !Sale.Enabled) return null;
  const data = shared.readJson(FILE) || {};
  if (data.Sale && data.Sale.Day === today()) return data.Sale;
  if (!shared.standalone()) return null; // the script makes it
  data.Sale = roll(loaded, Sale);
  shared.writeJson(FILE, data);
  return data.Sale;
}

function lines(loaded) {
  const sale = current(loaded);
  if (!sale) return null;
  return sale.Items.map((entry, index) => {
    const sticker = details(loaded, entry.Rarity, entry.Name);
    const stock = entry.Left > 0 ? `${entry.Left}/${entry.Stock} left` : 'SOLD OUT';
    return `\`${index + 1}\` ${sticker ? `${sticker.Emoji} **${entry.Name}** (${sticker.RarityName})` : entry.Name}: ${num(entry.Price)} coins, ${stock}`;
  });
}

const nextChange = () => (today() + 1) * 86400;

function register({ add, fail }) {
  add(
    new SlashCommandBuilder()
      .setName('stickersale')
      .setDescription("Today's sticker sale: limited stock, new stickers every day")
      .addIntegerOption((o) => o.setName('buy').setDescription('Number of the sticker to buy (leave empty to look)').setMinValue(1).setMaxValue(25))
      .addIntegerOption((o) => o.setName('amount').setDescription('How many (default 1)').setMinValue(1).setMaxValue(100)),
    async (interaction) => {
      const slot = interaction.options.getInteger('buy');
      const amount = interaction.options.getInteger('amount') || 1;
      if (!shared.standalone()) return play.respond(interaction, slot ? `stickersale buy ${slot} ${amount}` : 'stickersale', false);
      const loaded = game.get();
      const listing = loaded ? lines(loaded) : null;
      if (!listing) return fail(interaction, 'The sticker sale is closed. (Run `!exportbot` in the script if it should be open.)');
      if (!slot) return interaction.reply(`🛒 **Daily sticker sale** (new <t:${nextChange()}:R>)\n${listing.join('\n')}\nBuy with \`/store stickersale buy:<number>\`.`);

      const sale = current(loaded);
      const entry = sale.Items[slot - 1];
      const sticker = entry && details(loaded, entry.Rarity, entry.Name);
      if (!sticker) return fail(interaction, 'There is no sticker with that number today.');
      if (entry.Left < amount) return fail(interaction, entry.Left > 0 ? `Only ${entry.Left} left today.` : 'That one is sold out.');
      const cost = entry.Price * amount;
      const cap = store.capFor(interaction.user.id, loaded.MaxInventory);
      const out = store.edit(interaction.user.id, (data) => {
        if (data.Balance < cost) return { error: `That costs ${num(cost)} coins. You have ${num(data.Balance)}.` };
        if ((data.Items || []).length + amount > cap) return { error: 'Not enough inventory space.' };
        data.Balance -= cost;
        const item = {
          Name: sticker.Name, RarityKey: 'sticker', RarityName: sticker.RarityName, Emoji: sticker.Emoji,
          Wear: 'N/A', WearAbbr: 'N/A', StatTrak: false, Value: sticker.SellValue, CaseName: 'Daily Sale',
          Sticker: true, StickerName: sticker.Name, StickerRarity: entry.Rarity, StickerRarityName: sticker.RarityName, ValueMult: sticker.ValueMult,
        };
        store.addItems(data, Array.from({ length: amount }, () => ({ ...item })), cap);
        return {};
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      entry.Left -= amount;
      const data = shared.readJson(FILE) || {};
      data.Sale = sale;
      shared.writeJson(FILE, data);
      return interaction.reply(`🛒 ${interaction.user} bought ${amount}x ${sticker.Emoji} **${sticker.Name}** for ${num(cost)} coins. ${entry.Left} left today.\nBalance: ${num(out.data.Balance)}`);
    },
  );
}

module.exports = Object.assign(register, { lines, nextChange });
