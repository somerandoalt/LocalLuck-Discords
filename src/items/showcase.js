'use strict';
// /showcase (the script's !showcase and !flex): show one of your items off with
// its details, rank, stickers, pattern and the odds of pulling that exact combo.

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const carimages = require('../core/carimages');
const skinimages = require('../core/images');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');

const percent = (chance) => `${(chance * 100).toFixed(chance >= 0.1 ? 1 : 2)}%`;
const total = (list) => list.reduce((sum, entry) => sum + entry.Weight, 0);

module.exports = function register({ add, num, fail, itemLabel }) {
  const last = new Map();

  function stickerLine(item, loaded) {
    let list = item.Stickers;
    if (!list && item.StickerApplied && item.StickerName) list = [{ Name: item.StickerName, Rarity: item.StickerRarity, RarityName: item.StickerRarityName }];
    if (!list || list.length === 0) return null;
    const stickers = (loaded && loaded.Stickers) || {};
    const emojiOf = (entry) => {
      if (entry.Rarity === 'chase') return (stickers.Chase && stickers.Chase.Emoji) || '🌟';
      if (entry.Rarity === 'titan' || entry.RarityName === 'Titan Holo') return (stickers.Titan && stickers.Titan.Emoji) || '⭐';
      const rarity = (stickers.Rarities || []).find((r) => r.Key === entry.Rarity || r.Name === entry.RarityName);
      return rarity ? rarity.Emoji : '🏷️';
    };
    const counts = new Map();
    for (const entry of list) {
      const label = `${emojiOf(entry)} ${entry.Name}${entry.RarityName ? ` (${entry.RarityName})` : ''}`;
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return { text: [...counts].map(([label, n]) => (n > 1 ? `${label} x${n}` : label)).join(', '), count: list.length };
  }

  const entry = add(
    new SlashCommandBuilder()
      .setName('showcase')
      .setDescription('Show off one of your items (leave empty for your best skin)')
      .addStringOption((o) => o.setName('item').setDescription('Item id or name').setAutocomplete(true)),
    async (interaction) => {
      const found = store.view(interaction.user.id);
      if (found.error) return fail(interaction, found.error);
      const items = found.data.Items || [];
      if (items.length === 0) return fail(interaction, 'You have nothing to show off yet. Open a case first!');
      const roblox = store.robloxOf(interaction.user.id);
      const bypass = roblox ? host.bypassOf(roblox) : {};
      const wait = 10000 - (Date.now() - (last.get(interaction.user.id) || 0));
      if (wait > 0 && !bypass.Cooldowns) return fail(interaction, `Please wait ${Math.ceil(wait / 1000)}s.`);

      const loaded = game.get();
      const ranked = items
        .filter((item) => !item.Sticker && item.CaseName !== 'Shop' && item.RarityKey !== 'shop')
        .sort((a, b) => b.Value - a.Value || (a.Id || 0) - (b.Id || 0));
      const query = String(interaction.options.getString('item') || '').trim().toLowerCase().replace(/^#/, '');
      let item;
      if (query) {
        item = /^\d+$/.test(query)
          ? items.find((candidate) => candidate.Id === Number(query))
          : items.find((candidate) => `${candidate.CustomName || ''} ${candidate.Name}`.toLowerCase().includes(query));
        if (!item) return fail(interaction, 'No item like that. See `/inventory`.');
      } else {
        item = ranked[0];
        if (!item) return fail(interaction, 'You only have stickers or shop items. Pick one with the `item` option.');
      }
      last.set(interaction.user.id, Date.now());

      if (item.Sticker) {
        return interaction.reply(
          `✨ ${interaction.user} shows off #${item.Id}: ${item.Emoji || '🏷️'} ${item.StickerName || item.Name} Sticker\n` +
            `📋 Rarity: ${item.StickerRarityName || item.RarityName || '?'} | Boosts a skin's value by x${item.ValueMult || 1} when applied | Sells for ${num(item.Value)} coins | From: ${item.CaseName || 'unknown'}`,
        );
      }

      const hasWear = item.WearAbbr && item.WearAbbr !== 'N/A';
      let title = `${item.Favorite ? '⭐ ' : ''}${item.Special ? '💎 ' : ''}${item.Emoji || ''} ${item.StatTrak ? 'StatTrak™ ' : ''}${item.Souvenir ? 'Souvenir ' : ''}${item.Name}`;
      if (hasWear) title += ` (${item.Wear})`;
      if (item.CustomName) title = `"${item.CustomName}" - ${title}`;

      const pattern = loaded ? game.patternOf(loaded, item) : null;
      const details = [`Rarity: ${item.Emoji || ''} ${item.RarityName || '?'}`];
      if (hasWear) details.push(`Wear: ${item.Wear} (${item.WearAbbr})`);
      details.push(item.Souvenir ? 'Souvenir: Yes' : `StatTrak™: ${item.StatTrak ? 'Yes' : 'No'}`);
      if (item.Souvenir && item.SouvenirEvent) details.push(`${item.SouvenirEvent} ${item.SouvenirStage || ''}`.trim());
      if (pattern) details.push(`Pattern: ${pattern.Emoji || ''} ${game.patternLabel(loaded, item)}`);
      if (item.CaseName) details.push(`From: ${item.CaseName}`);
      details.push(`Worth: ${num(item.Value)} coins`);
      const rank = ranked.indexOf(item);
      if (rank >= 0) details.push(`Rank: #${rank + 1} of ${ranked.length} skins`);

      const stickers = stickerLine(item, loaded);
      const maxStickers = (loaded && loaded.ItemTools && loaded.ItemTools.MaxStickersPerSkin) || 4;
      const lines = [
        `✨ ${interaction.user} SHOWCASE #${item.Id}: ${title}`,
        `📋 ${details.join(' | ')}`,
        stickers ? `🎨 Stickers (${stickers.count}/${maxStickers}): ${stickers.text}` : `🎨 Stickers (0/${maxStickers}): none applied`,
      ];

      // The nerdy bits. Odds only for skins that came out of a case.
      if (loaded) {
        const nerd = [];
        let rarityChance;
        let wearChance;
        if (item.Souvenir) {
          const S = loaded.Souvenir;
          const pkg = S && Object.values(S.Packages || {}).find((def) => def.Name === item.CaseName);
          if (pkg) {
            const grades = game.souvenirGrades(S, pkg);
            const tier = grades.find((candidate) => candidate.Key === item.SouvenirTier);
            if (tier) nerd.push(`Souvenir ${tier.Name} odds ${percent(tier.Weight / total(grades))}`);
          }
        } else {
          const rarity = loaded.Rarities.find((entry2) => entry2.Key === item.RarityKey);
          if (rarity) {
            rarityChance = rarity.Weight / total(loaded.Rarities);
            nerd.push(`Rarity odds ${percent(rarityChance)}`);
          }
        }
        const wear = loaded.Wears.find((entry2) => entry2.Name === item.Wear);
        if (wear) {
          wearChance = wear.Weight / total(loaded.Wears);
          nerd.push(`${item.WearAbbr} odds ${percent(wearChance)}`);
        }
        if (item.StatTrak) nerd.push(`StatTrak™ odds ${percent(loaded.StatTrakChance)}`);
        if (pattern) nerd.push(`${pattern.Emoji || ''} ${pattern.TierName} | value x${Number(pattern.Mult.toFixed(2))}`);
        if (rarityChance && wearChance) {
          let combined = rarityChance * wearChance;
          if (item.StatTrak) combined *= loaded.StatTrakChance;
          if (pattern) combined /= (loaded.Patterns.SeedMax || 1000) + 1;
          if (combined > 0) nerd.push(`Exact combo: 1 in ${num(1 / combined)}`);
        }
        if (nerd.length > 0) lines.push(`🤓 ${nerd.join(' | ')}`);
      }
      // Cars and shop items get a picture (waits a few seconds for a first lookup).
      let picture = null;
      try {
        picture = await carimages.forItem(item, 4000);
        if (!picture && !item.Car && item.RarityName !== 'Car' && item.CaseName !== 'Shop') {
          picture = await Promise.race([skinimages.imageFor(item, pattern ? pattern.TierName : null), new Promise((resolve) => setTimeout(() => resolve(null), 4000))]);
        }
      } catch (error) {
        picture = null;
      }
      if (picture) return interaction.reply({ content: lines.join('\n'), embeds: [new EmbedBuilder().setColor(0x2b9348).setImage(picture)] });
      return interaction.reply(lines.join('\n'));
    },
  );
  entry.autocomplete = async (interaction) => {
    const found = store.view(interaction.user.id);
    if (found.error) return interaction.respond([]);
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(
      (found.data.Items || [])
        .filter((item) => `#${item.Id} ${item.CustomName || ''} ${item.Name}`.toLowerCase().includes(typed))
        .sort((a, b) => (b.Value || 0) - (a.Value || 0))
        .slice(0, 25)
        .map((item) => ({ name: `#${item.Id} ${itemLabel(item)} (${num(item.Value || 0)})`.slice(0, 100), value: String(item.Id) })),
    );
  };
};
