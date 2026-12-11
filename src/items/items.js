'use strict';
// Item tools: put stickers on skins (the script's !applysticker) and give items
// nicknames (!name, !unname). Limits and prices come from the script's export
// (botdata.json: ItemTools). A changed item reaches the script as an `itemset`
// edit and a used-up sticker as a `drop` edit (see store.js).

const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');

module.exports = function register({ add, num, fail, itemLabel }) {
  const lastUse = new Map();

  function cooldown(userId, key, seconds) {
    const roblox = store.robloxOf(userId);
    if (roblox && host.bypassOf(roblox).Cooldowns) return 0;
    const id = `${userId}:${key}`;
    const wait = seconds * 1000 - (Date.now() - (lastUse.get(id) || 0));
    if (wait > 0) return Math.ceil(wait / 1000);
    lastUse.set(id, Date.now());
    return 0;
  }

  const tools = () => {
    const loaded = game.get();
    return { MaxStickersPerSkin: 4, StickerMaxBonus: 600, NameCost: 100, NameMin: 2, NameMax: 20, ...((loaded && loaded.ItemTools) || {}) };
  };

  const isSkin = (item) => !item.Sticker && item.CaseName !== 'Shop' && item.RarityKey !== 'shop';
  const freeSticker = (item) => item.Sticker && !item.StickerApplied;

  // An item by id ("12" or "#12") or by part of its name or nickname.
  function findItem(pool, text) {
    const query = String(text || '').trim().toLowerCase().replace(/^#/, '');
    if (!query) return null;
    if (/^\d+$/.test(query)) return pool.find((item) => item.Id === Number(query)) || null;
    return (
      pool.find((item) => String(item.CustomName || '').toLowerCase() === query || String(item.Name).toLowerCase() === query) ||
      pool.find((item) => `${item.CustomName || ''} ${item.Name}`.toLowerCase().includes(query)) ||
      null
    );
  }

  // Autocomplete over the player's own items.
  const complete = (filterFor) => async (interaction) => {
    const found = store.view(interaction.user.id);
    if (found.error) return interaction.respond([]);
    const focused = interaction.options.getFocused(true);
    const typed = String(focused.value || '').toLowerCase();
    const filter = filterFor(focused.name);
    const choices = (found.data.Items || [])
      .filter(filter)
      .filter((item) => `#${item.Id} ${item.CustomName || ''} ${item.Name}`.toLowerCase().includes(typed))
      .sort((a, b) => (b.Value || 0) - (a.Value || 0))
      .slice(0, 25)
      .map((item) => ({ name: `#${item.Id} ${itemLabel(item)} (${num(item.Value || 0)})`.slice(0, 100), value: String(item.Id) }));
    return interaction.respond(choices);
  };

  // /applysticker ----------------------------------------------------------------
  const applyEntry = add(
    new SlashCommandBuilder()
      .setName('applysticker')
      .setDescription('Put a sticker on a skin to raise its value (the sticker is used up)')
      .addStringOption((o) => o.setName('sticker').setDescription('Sticker id or name').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('skin').setDescription('Skin id or name').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many copies of that sticker to put on').setMinValue(1).setMaxValue(10)),
    async (interaction) => {
      const T = tools();
      const roblox = store.robloxOf(interaction.user.id);
      if (!roblox) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const wanted = interaction.options.getInteger('count') || 1;

      const out = store.editRoblox(
        roblox,
        (data) => {
          const items = data.Items || [];
          const stickerPool = items.filter(freeSticker);
          const sticker = findItem(stickerPool, interaction.options.getString('sticker'));
          if (!sticker) return { error: 'No unused sticker like that. See `/items stickers`.' };
          const skin = findItem(items.filter((item) => !item.Sticker), interaction.options.getString('skin'));
          if (!skin) return { error: 'No skin like that. See `/inventory`.' };
          if (!isSkin(skin)) return { error: 'Stickers only go on case skins, not on stickers or shop items.' };

          // Skins saved before multi stickers only have the single-sticker fields.
          if (!skin.Stickers && skin.StickerApplied && skin.StickerName) {
            skin.Stickers = [{ Name: skin.StickerName, Rarity: skin.StickerRarity, RarityName: skin.StickerRarityName }];
          }
          const free = T.MaxStickersPerSkin - (skin.Stickers ? skin.Stickers.length : 0);
          if (free <= 0) return { error: `That skin already has ${T.MaxStickersPerSkin} stickers, which is the most it can hold.` };
          const wait = cooldown(interaction.user.id, 'sticker', 3);
          if (wait) return { error: `Please wait ${wait}s.` };

          const chosen = [sticker];
          for (const candidate of stickerPool) {
            if (chosen.length >= Math.min(wanted, free)) break;
            if (candidate !== sticker && candidate.Name === sticker.Name) chosen.push(candidate);
          }
          let note = '';
          if (chosen.length < wanted) note = `\nℹ️ Wanted ${wanted} but ${chosen.length < free ? `you only have ${chosen.length}` : `only ${free} more fit`}, putting ${chosen.length} on.`;

          skin.Stickers = skin.Stickers || [];
          const usedIds = new Set();
          for (const used of chosen) {
            const mult = used.ValueMult || 1;
            const cap = used.StickerRarity === 'chase' && T.StickerChaseMaxBonus ? T.StickerChaseMaxBonus : T.StickerMaxBonus;
            const bonus = Math.min(cap, Math.floor(skin.Value * (mult - 1) + 0.5));
            skin.Value += Math.max(0, bonus);
            skin.Stickers.push({ Name: used.StickerName || used.Name, Rarity: used.StickerRarity, RarityName: used.StickerRarityName });
            usedIds.add(used.Id);
          }
          const newest = skin.Stickers[skin.Stickers.length - 1];
          skin.StickerApplied = true;
          skin.StickerName = newest.Name;
          skin.StickerRarity = newest.Rarity;
          skin.StickerRarityName = newest.RarityName;
          data.Items = items.filter((item) => !usedIds.has(item.Id));

          return { text: `🎨 ${interaction.user} put ${sticker.StickerName || sticker.Name} Sticker${chosen.length > 1 ? ` x${chosen.length}` : ''} on ${itemLabel(skin)} | Worth: ${num(skin.Value)} | ${skin.Stickers.length}/${T.MaxStickersPerSkin} stickers${note}` };
        },
        { drop: true }, // the stickers are used up, not sold
      );
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(out.result.text);
    },
  );
  applyEntry.autocomplete = complete((option) => (option === 'sticker' ? freeSticker : isSkin));

  // /tradeup ---------------------------------------------------------------------
  // The script's trade-up contracts: 10 skins of one rarity (5 for Covert) become
  // 1 of the next rarity, from the cases the inputs came from. The result's wear
  // is the inputs' average and its value is Payback of what went in.
  function tradeEligible(loaded, T, item) {
    if (item.Sticker || item.Souvenir || item.Favorite || item.Contraband) return false;
    if (item.CaseName === 'Shop' || item.RarityKey === 'shop') return false;
    if ((item.Stickers && item.Stickers.length > 0) || item.StickerApplied) return false;
    if (!T.Next[item.RarityKey]) return false;
    return Boolean(caseByName(loaded, item.CaseName));
  }

  const caseByName = (loaded, name) => Object.values(loaded.Cases || {}).find((def) => def.Name === name) || null;
  const rarityOf = (loaded, key) => loaded.Rarities.find((entry) => entry.Key === key) || { Key: key, Name: key, Emoji: '', ValueMult: 1 };

  function analyse(loaded, T, list) {
    if (list.length === 0) return { error: 'Pick some skins first.' };
    const rarityKey = list[0].RarityKey;
    const need = T.Inputs[rarityKey];
    if (!need) return { error: "That rarity can't be traded up." };
    if (list.length !== need) return { error: `A ${rarityOf(loaded, rarityKey).Name} contract needs exactly ${need} skins (you picked ${list.length}).` };
    const nextKey = T.Next[rarityKey];
    const stat = list[0].StatTrak === true;
    let total = 0;
    let wearSum = 0;
    const weighted = [];
    const chances = new Map();
    for (const item of list) {
      if (!tradeEligible(loaded, T, item)) return { error: `#${item.Id} can't be used (favourite, sticker, Souvenir, shop item, top tier, or a case the bot doesn't know).` };
      if (item.RarityKey !== rarityKey) return { error: 'All skins must be the same rarity.' };
      if ((item.StatTrak === true) !== stat) return { error: "StatTrak and normal skins can't be mixed." };
      const caseDef = caseByName(loaded, item.CaseName);
      const pool = caseDef.Items[nextKey];
      if (!pool || pool.length === 0) return { error: `${item.CaseName} has nothing to trade up into.` };
      total += item.Value;
      const wearAt = loaded.Wears.findIndex((wear) => wear.Abbr === item.WearAbbr);
      wearSum += wearAt >= 0 ? wearAt + 1 : 3;
      weighted.push(caseDef);
      for (const name of pool) chances.set(name, (chances.get(name) || 0) + 1 / (list.length * pool.length));
    }
    const outcomes = [...chances].map(([Name, Chance]) => ({ Name, Chance })).sort((a, b) => b.Chance - a.Chance || a.Name.localeCompare(b.Name));
    const wearIndex = Math.min(Math.max(Math.floor(wearSum / list.length + 0.5), 1), loaded.Wears.length);
    return { info: { Rarity: rarityKey, Next: nextKey, Stat: stat, Total: total, Wear: loaded.Wears[wearIndex - 1], Weighted: weighted, Outcomes: outcomes, Count: list.length } };
  }

  function rollOutput(loaded, T, info) {
    const caseDef = info.Weighted[Math.floor(Math.random() * info.Weighted.length)];
    const pool = caseDef.Items[info.Next];
    const name = pool[Math.floor(Math.random() * pool.length)];
    const item = game.rollCaseItem(loaded, caseDef, { Rarity: info.Next, Name: name, Wear: info.Wear.Abbr, StatTrak: info.Stat || undefined });
    if (!item) return null;
    // StatTrak follows the inputs, never the random roll.
    const base = item.Value / (item.StatTrak ? loaded.StatTrakMultiplier || 1 : 1);
    item.StatTrak = info.Stat;
    const nextRarity = rarityOf(loaded, info.Next);
    let mean = 0;
    for (const def of info.Weighted) mean += def.Price * nextRarity.ValueMult;
    mean = (mean / info.Weighted.length) * info.Wear.Mult * 1.025;
    item.Value = Math.max(1, Math.floor((T.Payback * info.Total * base) / mean + 0.5));
    return { item, base };
  }

  add(
    new SlashCommandBuilder()
      .setName('tradeup')
      .setDescription('Trade 10 skins of one rarity (5 Covert) for 1 of the next rarity')
      .addStringOption((o) =>
        o
          .setName('rarity')
          .setDescription('Use your cheapest skins of this rarity')
          .addChoices({ name: 'Mil-Spec', value: 'milspec' }, { name: 'Restricted', value: 'restricted' }, { name: 'Classified', value: 'classified' }, { name: 'Covert', value: 'covert' }),
      )
      .addBooleanOption((o) => o.setName('stattrak').setDescription('Use StatTrak skins (the result is StatTrak too)'))
      .addStringOption((o) => o.setName('ids').setDescription('Or pick the skins yourself: item ids separated by spaces'))
      .addBooleanOption((o) => o.setName('confirm').setDescription('Sign the contract (without this you only get a preview)')),
    async (interaction) => {
      const loaded = game.get();
      const T = loaded && loaded.TradeUp;
      if (!T) return fail(interaction, 'The trade-up data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
      if (!T.Enabled) return fail(interaction, '🔴 Trade-ups are turned off.');
      const roblox = store.robloxOf(interaction.user.id);
      if (!roblox) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const rarityKey = interaction.options.getString('rarity');
      const stat = interaction.options.getBoolean('stattrak') === true;
      const idText = String(interaction.options.getString('ids') || '').trim();
      const confirmed = interaction.options.getBoolean('confirm') === true;
      const luck = host.luckOf(roblox) + require('../core/events').luckLevel() + require('../core/serverevents').luckFor(interaction.guildId);

      // The skins this contract would use, from the player's current inventory.
      const choose = (data) => {
        const items = data.Items || [];
        if (idText) {
          const list = [];
          const seen = new Set();
          for (const token of idText.split(/[\s,]+/).filter(Boolean)) {
            const id = Number(token.replace(/^#/, ''));
            if (!Number.isInteger(id)) return { error: 'The ids must be numbers, like `12 15 20`.' };
            if (seen.has(id)) return { error: `#${id} is listed twice.` };
            seen.add(id);
            const found = items.find((item) => item.Id === id);
            if (!found) return { error: `You don't have an item #${id}. See \`/inventory\`.` };
            list.push(found);
          }
          return { list };
        }
        const need = T.Inputs[rarityKey];
        const pool = items.filter((item) => item.RarityKey === rarityKey && tradeEligible(loaded, T, item) && (item.StatTrak === true) === stat);
        if (pool.length < need) return { error: `You need ${need} usable ${stat ? 'StatTrak ' : ''}${rarityOf(loaded, rarityKey).Name} skins and have ${pool.length}. Favourites and stickered skins don't count.` };
        pool.sort((a, b) => a.Value - b.Value || a.Id - b.Id);
        return { list: pool.slice(0, need) };
      };

      const rarityText = (key) => `${rarityOf(loaded, key).Emoji} ${rarityOf(loaded, key).Name}`;

      if (!rarityKey && !idText) {
        const found = store.view(interaction.user.id);
        const parts = T.Order.map((key) => {
          const usable = (found.data.Items || []).filter((item) => item.RarityKey === key && tradeEligible(loaded, T, item));
          const statCount = usable.filter((item) => item.StatTrak).length;
          return `${rarityOf(loaded, key).Emoji} ${usable.length - statCount}/${T.Inputs[key]}${statCount > 0 ? ` (StatTrak ${statCount})` : ''}`;
        });
        return interaction.reply({ content: `🔁 **Trade-Up:** ${T.Inputs.milspec} skins of a rarity make 1 of the next one up (Covert takes ${T.Inputs.covert}). You have: ${parts.join(' | ')}\nUse \`/items tradeup rarity:<rarity>\` for your cheapest skins, or \`ids:\` to pick your own. Add \`confirm:true\` to sign.`, flags: 64 });
      }

      if (!confirmed) {
        const found = store.view(interaction.user.id);
        const picked = choose(found.data);
        if (picked.error) return fail(interaction, picked.error);
        const checked = analyse(loaded, T, picked.list);
        if (checked.error) return fail(interaction, checked.error);
        const info = checked.info;
        const shown = info.Outcomes.slice(0, T.ShownOutcomes || 6).map((o) => `${o.Name} ${(o.Chance * 100).toFixed(1)}%`);
        if (info.Outcomes.length > shown.length) shown.push(`+${info.Outcomes.length - shown.length} more`);
        const used = picked.list.map((item) => `#${item.Id}`).join(' ');
        return interaction.reply({
          content: `🔁 **Contract preview:** ${info.Count}x ${rarityText(info.Rarity)}${info.Stat ? ' StatTrak™' : ''} into 1 ${rarityText(info.Next)} | Average wear: ${info.Wear.Abbr} | Value going in: ${num(info.Total)}\n🎯 Could become: ${shown.join(' | ')}\nSkins used: ${used}\n⚠️ The skins are used up. Run it again with \`confirm:true\` to sign.`,
          flags: 64,
        });
      }

      const out = store.editRoblox(
        roblox,
        (data) => {
          const picked = choose(data);
          if (picked.error) return { error: picked.error };
          const checked = analyse(loaded, T, picked.list);
          if (checked.error) return { error: checked.error };
          const wait = cooldown(interaction.user.id, 'tradeup', 5);
          if (wait) return { error: `Please wait ${wait}s.` };
          const info = checked.info;
          const rolled = host.luckyRoll(luck, () => rollOutput(loaded, T, info), (candidate) => candidate.base);
          if (!rolled) return { error: "The contract couldn't be made. Nothing was used." };
          const usedIds = new Set(picked.list.map((item) => item.Id));
          data.Items = (data.Items || []).filter((item) => !usedIds.has(item.Id));
          store.addItems(data, [rolled.item], loaded.MaxInventory);
          return { info, item: rolled.item };
        },
        { drop: true }, // the inputs are used up, not sold
      );
      if (out.result.error) return fail(interaction, out.result.error);
      const { info, item } = out.result;
      const pattern = game.patternOf(loaded, item);
      const flair = `${item.Special ? `💎💎 ${pattern ? pattern.TierName.toUpperCase() : 'RARE'} PATTERN! 💎💎 ` : ''}${item.RarityKey === 'rare' ? '🟡🟡 RARE SPECIAL ITEM! 🟡🟡 ' : ''}`;
      return interaction.reply(`🔁 ${interaction.user} signs a contract: ${info.Count}x ${rarityText(info.Rarity)}${info.Stat ? ' StatTrak™' : ''}\n${flair}${item.RarityName}: ${itemLabel(item)} | Worth: ${num(item.Value)}`);
    },
  );

  // /name ------------------------------------------------------------------------
  function checkName(T, raw) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    if (text.length < T.NameMin || text.length > T.NameMax) return { error: `Nicknames are ${T.NameMin} to ${T.NameMax} characters.` };
    if (!/^[A-Za-z0-9\s\-_'.!]+$/.test(text)) return { error: "Nicknames can only use letters, numbers, spaces and - _ ' . !" };
    if (/^#?\d+$/.test(text) || ['on', 'to', 'as', 'all', 'last', 'junk', 'pair', 'pairs', 'none', 'nothing'].includes(text.toLowerCase())) {
      return { error: 'That nickname would be mistaken for an id or a command word. Try another.' };
    }
    if (!/[A-Za-z0-9]/.test(text)) return { error: 'Nicknames need at least one letter or number.' };
    return { name: text };
  }

  const nameEntry = add(
    new SlashCommandBuilder()
      .setName('name')
      .setDescription('Give an item a nickname')
      .addStringOption((o) => o.setName('item').setDescription('Item id or name').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('nickname').setDescription('The nickname').setRequired(true).setMaxLength(40)),
    async (interaction) => {
      const T = tools();
      const checked = checkName(T, interaction.options.getString('nickname'));
      if (checked.error) return fail(interaction, checked.error);
      const out = store.edit(interaction.user.id, (data) => {
        const item = findItem(data.Items || [], interaction.options.getString('item'));
        if (!item) return { error: 'No item like that. See `/inventory`.' };
        if (item.CustomName === checked.name) return { error: 'That item is already called that.' };
        if (T.NameCost > 0 && data.Balance < T.NameCost) return { error: `A nickname costs ${num(T.NameCost)} coins. You have ${num(data.Balance)}.` };
        const wait = cooldown(interaction.user.id, 'name', 3);
        if (wait) return { error: `Please wait ${wait}s.` };
        if (T.NameCost > 0) data.Balance -= T.NameCost;
        item.CustomName = checked.name;
        return { text: `🏷️ ${interaction.user} named #${item.Id}: ${itemLabel(item)}${T.NameCost > 0 ? ` (-${num(T.NameCost)} coins)` : ''}` };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(out.result.text);
    },
  );
  nameEntry.autocomplete = complete(() => () => true);

  // /unname ----------------------------------------------------------------------
  const unnameEntry = add(
    new SlashCommandBuilder()
      .setName('unname')
      .setDescription("Remove an item's nickname")
      .addStringOption((o) => o.setName('item').setDescription('Item id or nickname').setRequired(true).setAutocomplete(true)),
    async (interaction) => {
      const out = store.edit(interaction.user.id, (data) => {
        const item = findItem((data.Items || []).filter((entry) => entry.CustomName), interaction.options.getString('item'));
        if (!item) return { error: 'No named item like that.' };
        const old = item.CustomName;
        delete item.CustomName;
        return { text: `🏷️ Removed the nickname "${old}" from #${item.Id}.` };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply({ content: out.result.text, flags: 64 });
    },
  );
  unnameEntry.autocomplete = complete(() => (item) => Boolean(item.CustomName));
};
