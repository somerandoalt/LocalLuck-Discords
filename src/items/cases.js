'use strict';
// Case opening and sticker capsules. Case lists, prices and odds come from the
// script's export (see gamedata.js), so they always match the script.

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const images = require('../core/images');
const host = require('../core/host');
const events = require('../core/events');
const seasons = require('./seasons');
const shared = require('../core/shared');
const play = require('../core/play');

// Download the skin image list in the background so the first /case is quick.
images.load();

module.exports = function register({ add, num, onCooldown, fail, itemLabel }) {
  function data(interaction) {
    const loaded = game.get();
    if (!loaded) {
      fail(interaction, 'The case data is not available yet. Start the Roblox script with sync on (it exports it after about 10 seconds), or use `!exportbot` there.');
      return null;
    }
    return loaded;
  }

  // The script's multi-open bonus (!mcases, !msticker): a share of the opened
  // items' total value, paid in coins, for the highest tier the count reaches.
  // The items themselves are kept, so only the bonus is paid.
  function multiBonus(config, field, count, totalValue) {
    if (!config || !config.Enabled || count < (config[`Min${field}`] || 2)) return 0;
    const rate = (config.BonusTiers || []).reduce((top, tier) => (count >= tier[field] && tier.Bonus > top ? tier.Bonus : top), 0);
    return rate > 0 && totalValue > 0 ? Math.floor(totalValue * rate + 0.5) : 0;
  }

  function complete(kind) {
    return async (interaction) => {
      const loaded = game.get();
      const typed = String(interaction.options.getFocused() || '').toLowerCase();
      if (!loaded) return interaction.respond([]);
      const entries =
        kind === 'case'
          ? seasons.onSale(loaded, 'Case', loaded.CaseOrder, loaded.Cases).map((key) => ({ key, def: loaded.Cases[key] }))
          : seasons.onSale(loaded, 'Capsule', loaded.Stickers.Order, loaded.Stickers.Capsules).map((key) => ({ key, def: loaded.Stickers.Capsules[key] }));
      const choices = entries
        .filter(({ key, def }) => key.includes(typed) || def.Name.toLowerCase().includes(typed))
        .slice(0, 25)
        .map(({ key, def }) => ({ name: `${def.Name} (${num(def.Price)})`.slice(0, 100), value: key }));
      return interaction.respond(choices);
    };
  }

  // /cases -----------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('cases').setDescription('List the cases and their prices'), async (interaction) => {
    const loaded = data(interaction);
    if (!loaded) return null;
    const lines = seasons
      .onSale(loaded, 'Case', loaded.CaseOrder, loaded.Cases)
      .map((key) => `\`${key}\` ${loaded.Cases[key].Name} — ${num(loaded.Cases[key].Price)}${seasons.isLimited(loaded, key, loaded.Cases[key]) ? ' (limited stock)' : ''}`);
    return interaction.reply(shared.compact(`📦 **Cases**\n${lines.join('\n')}\nOpen one with \`/case\`. \`/store seasons\` shows seasonal items, \`/store supply\` the limited stock.`));
  });

  // /case ------------------------------------------------------------------------
  const caseEntry = add(
    new SlashCommandBuilder()
      .setName('case')
      .setDescription('Buy and open a case')
      .addStringOption((o) => o.setName('case').setDescription('Which case').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many at once (25, up to 100 with the Case Opener upgrade)').setMinValue(1).setMaxValue(100))
      .addBooleanOption((o) => o.setName('quick').setDescription('Quick open: skip the animation (good for big counts)'))
      .addBooleanOption((o) => o.setName('stash').setDescription('Open from your stash instead of buying (see /buycase)')),
    async (interaction) => {
      const loaded = data(interaction);
      if (!loaded) return null;
      const found = game.findCase(loaded, interaction.options.getString('case'));
      if (!found) return fail(interaction, 'Unknown case. See `/cases`.');
      const count = interaction.options.getInteger('count') || 1;
      const maxOpens = store.multiCapFor(interaction.user.id, loaded);
      if (interaction.options.getBoolean('quick') || count > 25) interaction.skipAnimation = true;
      if (count > maxOpens) {
        const more = maxOpens < 100 ? ' Buy the Case Opener upgrade (`/crimes upgrades`) to open up to 100.' : '';
        return fail(interaction, `You can open at most ${maxOpens} cases at once.${more}`);
      }

      // Host rigging from the script: luck, bypass and forced rolls.
      const roblox = store.robloxOf(interaction.user.id);
      const luck = (roblox ? host.luckOf(roblox) : 0) + events.luckLevel() + require('../core/serverevents').luckFor(interaction.guildId);
      const bypass = roblox ? host.bypassOf(roblox) : {};
      const wait = bypass.Cooldowns ? 0 : onCooldown(interaction.user.id, 'case');
      if (wait) return fail(interaction, `Please wait ${wait}s.`);

      const fromStash = interaction.options.getBoolean('stash') === true;
      // Seasons and limited stock. A stashed case was already bought, so it opens any time.
      const limited = !fromStash && seasons.isLimited(loaded, found.key, found.def);
      if (!fromStash) {
        const season = seasons.seasonBlock(loaded, 'Case', found.key, found.def);
        if (season) return fail(interaction, season);
        // The stock is shared state: the script owns it while it is online.
        if (limited && !shared.standalone()) return play.respond(interaction, `case ${found.key}${count > 1 ? ` x${count}` : ''}`, false);
        const blocked = seasons.caseBlock(loaded, found.key, found.def, count);
        if (blocked) return fail(interaction, blocked);
      }
      const cost = fromStash ? 0 : found.def.Price * count;
      let forcedUses = 0;
      const outcome = store.edit(interaction.user.id, (player) => {
        if (fromStash) {
          const stash = player.Stash && player.Stash.Cases ? player.Stash.Cases : {};
          const held = stash[found.key] || 0;
          if (held < count) return { error: `You hold ${held} ${found.def.Name} in your stash. Buy more with \`/store buycase\`.` };
          if (held - count > 0) stash[found.key] = held - count;
          else delete stash[found.key];
        } else {
          if (cost > player.Balance) return { error: `${count}x ${found.def.Name} costs ${num(cost)} coins. You have ${num(player.Balance)}.` };
          player.Balance -= cost;
        }
        const items = [];
        for (let i = 0; i < count; i += 1) {
          const forced = roblox ? host.forcedFor(roblox, 'Case') : null;
          if (forced && (forced.Left < 0 || forced.Left > forcedUses)) {
            forcedUses += 1;
            items.push(game.rollCaseItem(loaded, found.def, forced));
          } else {
            items.push(host.luckyRoll(luck, () => game.rollCaseItem(loaded, found.def), (item) => item.Value));
          }
        }
        const result = store.addItems(player, items, store.capFor(interaction.user.id, loaded.MaxInventory));
        const bonus = 0; // no multi-open bonus for cases
        player.Balance += bonus;
        return { items, bonus, ...result };
      });
      if (outcome.error) return fail(interaction, outcome.error);
      if (outcome.result.error) return fail(interaction, outcome.result.error);
      for (let i = 0; i < forcedUses; i += 1) host.useForce(roblox, 'Case');
      const stockNote = limited ? seasons.consume(loaded, found.key, found.def, count) : '';

      const { items, autoSold, bonus } = outcome.result;
      const note = `${autoSold > 0 ? ` (${autoSold} auto-sold, inventory full)` : ''}${bonus > 0 ? ` | 🎁 Multi-open bonus: +${num(bonus)} coins` : ''}`;
      const best = items.reduce((a, b) => (b.Value > a.Value ? b : a));
      const pattern = game.patternOf(loaded, best);
      const patternText = pattern ? `${pattern.Emoji || ''} ${game.patternLabel(loaded, best)}`.trim() : null;

      let image = null;
      try {
        // Never let a slow download push the reply past Discord's 3 second limit.
        image = await Promise.race([
          images.imageFor(best, pattern ? pattern.TierName : null),
          new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
        ]);
      } catch (error) {
        image = null;
      }

      let casePicture = null;
      try {
        casePicture = await Promise.race([images.caseImage(found.key, found.def), new Promise((resolve) => setTimeout(() => resolve(null), 1500))]);
      } catch (error) {
        casePicture = null;
      }

      let text;
      if (count === 1) {
        const header = best.RarityKey === 'rare' ? '🟡🟡 RARE SPECIAL ITEM! 🟡🟡 ' : '';
        text = `📦 ${interaction.user} opens ${found.def.Name}\n${header}${best.Emoji} ${best.RarityName}: ${itemLabel(best)} | Worth: ${num(best.Value)}${note} | Balance: ${num(outcome.data.Balance)}`;
      } else {
        const total = items.reduce((sum, item) => sum + item.Value, 0);
        const net = total - cost;
        text = `📦 ${interaction.user} opened ${count}x ${found.def.Name} (cost ${num(cost)}) | Best: ${itemLabel(best)} worth ${num(best.Value)} | Total: ${num(total)} (${net >= 0 ? '+' : ''}${num(net)})${note} | Balance: ${num(outcome.data.Balance)}`;
      }
      if (patternText) text += `\n🎨 Pattern: **${patternText}**`;
      text += stockNote;

      const payload = { content: text };
      if (image || casePicture) {
        const card = new EmbedBuilder().setTitle(itemLabel(best).slice(0, 250)).setFooter({ text: patternText || `${best.Wear}` });
        if (image) card.setImage(image);
        if (casePicture) card.setThumbnail(casePicture);
        payload.embeds = [card];
      }
      return interaction.reply(payload);
    },
  );
  caseEntry.autocomplete = complete('case');

  // /caseodds --------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('caseodds').setDescription('Drop odds for cases'), async (interaction) => {
    const loaded = data(interaction);
    if (!loaded) return null;
    const total = loaded.Rarities.reduce((sum, rarity) => sum + rarity.Weight, 0);
    const parts = loaded.Rarities.map((rarity) => `${rarity.Emoji} ${rarity.Name} ${((rarity.Weight / total) * 100).toFixed(2)}%`);
    const wearTotal = loaded.Wears.reduce((sum, wear) => sum + wear.Weight, 0);
    const wears = loaded.Wears.map((wear) => `${wear.Abbr} ${((wear.Weight / wearTotal) * 100).toFixed(0)}%`);
    return interaction.reply(
      `📊 **Case odds**\n${parts.join(' | ')}\nWear: ${wears.join(' | ')} | StatTrak™ ${(loaded.StatTrakChance * 100).toFixed(0)}%`,
    );
  });

  // /sticker ---------------------------------------------------------------------
  const stickerEntry = add(
    new SlashCommandBuilder()
      .setName('sticker')
      .setDescription('List sticker capsules, or buy and open one')
      .addStringOption((o) => o.setName('capsule').setDescription('Which capsule (leave empty to list them)').setAutocomplete(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many to open at once (up to 100; over 25 skips the animation)').setMinValue(1).setMaxValue(100))
      .addBooleanOption((o) => o.setName('stash').setDescription('Open from your stash instead of buying (see /buysticker)')),
    async (interaction) => {
      const loaded = data(interaction);
      if (!loaded) return null;
      const query = interaction.options.getString('capsule');

      if (!query) {
        const lines = seasons.onSale(loaded, 'Capsule', loaded.Stickers.Order, loaded.Stickers.Capsules).map((key) => `\`${key}\` ${loaded.Stickers.Capsules[key].Name} — ${num(loaded.Stickers.Capsules[key].Price)}`);
        return interaction.reply(`🏷️ **Sticker capsules**\n${lines.join('\n')}\nOpen one with \`/sticker capsule:<name>\`.`);
      }

      const found = game.findCapsule(loaded, query);
      if (!found) return fail(interaction, 'Unknown capsule. Use `/sticker` to see the list.');
      if (interaction.options.getBoolean('stash') !== true) {
        const season = seasons.seasonBlock(loaded, 'Capsule', found.key, found.def);
        if (season) return fail(interaction, season);
      }
      const roblox = store.robloxOf(interaction.user.id);
      const luck = (roblox ? host.luckOf(roblox) : 0) + events.luckLevel() + require('../core/serverevents').luckFor(interaction.guildId);
      const bypass = roblox ? host.bypassOf(roblox) : {};
      const wait = bypass.Cooldowns ? 0 : onCooldown(interaction.user.id, 'sticker');
      if (wait) return fail(interaction, `Please wait ${wait}s.`);

      const count = interaction.options.getInteger('count') || 1;
      if (count > 25) interaction.skipAnimation = true;
      const fromStash = interaction.options.getBoolean('stash') === true;
      const cost = fromStash ? 0 : found.def.Price * count;
      let forcedUses = 0;
      const outcome = store.edit(interaction.user.id, (player) => {
        const stash = player.Stash && player.Stash.Capsules ? player.Stash.Capsules : {};
        if (fromStash) {
          const held = stash[found.key] || 0;
          if (held < count) return { error: `You hold ${held} ${found.def.Name} in your stash. Buy more with \`/store buysticker\`.` };
        } else if (cost > player.Balance) {
          return { error: `${count}x ${found.def.Name} costs ${num(cost)} coins. You have ${num(player.Balance)}.` };
        }
        const stickers = [];
        for (let i = 0; i < count; i += 1) {
          const forced = roblox ? host.forcedFor(roblox, 'Sticker') : null;
          let sticker;
          if (forced && (forced.Left < 0 || forced.Left > forcedUses)) {
            forcedUses += 1;
            sticker = game.rollSticker(loaded, found.key, found.def, forced);
          } else {
            sticker = host.luckyRoll(luck, () => game.rollSticker(loaded, found.key, found.def), (s) => s.ValueMult || 0);
          }
          if (!sticker) return { error: 'That capsule is empty right now.' };
          stickers.push(sticker);
        }
        player.Balance -= cost;
        if (fromStash) {
          if (stash[found.key] - count > 0) stash[found.key] -= count;
          else delete stash[found.key];
        }
        const items = stickers.map((sticker) => game.stickerItem(sticker, found.def));
        const result = store.addItems(player, items, store.capFor(interaction.user.id, loaded.MaxInventory));
        const bonus = multiBonus(loaded.MultiSticker, 'Stickers', count, items.reduce((sum, item) => sum + (item.Value || 0), 0));
        player.Balance += bonus;
        return { stickers, bonus, ...result };
      });
      if (outcome.error) return fail(interaction, outcome.error);
      if (outcome.result.error) return fail(interaction, outcome.result.error);
      for (let i = 0; i < forcedUses; i += 1) host.useForce(roblox, 'Sticker');

      const { stickers, autoSold, bonus } = outcome.result;
      const note = `${autoSold > 0 ? ` (${autoSold} sold for coins, inventory full)` : ''}${bonus > 0 ? `\n🎁 Multi-open bonus: +${num(bonus)} coins` : ''}`;
      const lines = stickers.map((s) => `${s.RarityKey === 'titan' ? '⭐⭐ TITAN HOLO! ⭐⭐ ' : s.RarityKey === 'chase' ? '🌟🌟 CHASE STICKER!!! 🌟🌟 ' : ''}${s.Emoji} ${s.RarityName}: ${s.Name} Sticker`);
      let listing = lines.join('\n');
      if (stickers.length > 10) {
        // Big opens get a summary by rarity (a long list would not fit in one message).
        const tally = new Map();
        for (const s of stickers) {
          const label = `${s.Emoji} ${s.RarityName}`;
          tally.set(label, (tally.get(label) || 0) + 1);
        }
        const best = stickers.reduce((a, b) => ((b.ValueMult || 0) > (a.ValueMult || 0) ? b : a));
        listing = `${[...tally].map(([label, n]) => `${label} x${n}`).join(' | ')}\nBest: ${best.Emoji} ${best.RarityName}: ${best.Name} Sticker`;
      }
      return interaction.reply(`🏷️ ${interaction.user} opens ${count > 1 ? `${count}x ` : ''}${found.def.Name}\n${listing}${note}\nBalance: ${num(outcome.data.Balance)}`);
    },
  );
  stickerEntry.autocomplete = complete('sticker');

  // /stickers --------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('stickers').setDescription('Your stickers'), async (interaction) => {
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const stickers = (found.data.Items || []).filter((item) => item.Sticker);
    if (stickers.length === 0) return interaction.reply({ content: '🏷️ You have no stickers.', flags: 64 });
    stickers.sort((a, b) => (b.ValueMult || 0) - (a.ValueMult || 0));
    const lines = stickers.slice(0, 25).map((item) => `\`${item.Id}\` ${item.Emoji} ${item.RarityName}: ${item.Name} — ${num(item.Value)}`);
    return interaction.reply({ content: `🏷️ **Your stickers** (${stickers.length}, best first)\n${lines.join('\n')}`, flags: 64 });
  });
};
