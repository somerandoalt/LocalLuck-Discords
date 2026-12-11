'use strict';
// Shop and car dealership, native ports of the script's !shop, !shopinv,
// !dealership, !garage, !drive, !park, !mechanic and !chopshop. Cars are
// inventory items (RarityKey "shop") carrying a Car record, exactly like the
// script saves them, so both sides share them. Needs botdata.json (!exportbot).

const { SlashCommandBuilder, MessageFlags, EmbedBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const images = require('../core/carimages');

// A reply with a big picture (cars) or a small one (shop emoji) when there is one.
function withPicture(text, { image, thumb } = {}, ephemeral = false) {
  const embed = new EmbedBuilder().setDescription(text.slice(0, 4000)).setColor(0x2b9348);
  if (image) embed.setImage(image);
  else if (thumb) embed.setThumbnail(thumb);
  return ephemeral ? { embeds: [embed], flags: MessageFlags.Ephemeral } : { embeds: [embed], allowedMentions: { parse: [] } };
}

const EPHEMERAL = MessageFlags.Ephemeral;
const pct = (value) => `${Math.floor(value * 100 + 0.5)}%`;

module.exports = function register({ add, num, onCooldown, fail }) {
  function shopData(interaction) {
    const loaded = game.get();
    if (!loaded || !loaded.Shop || !loaded.Dealership) {
      fail(interaction, 'The shop data is not available yet. Run `!exportbot` in the Roblox script once.');
      return null;
    }
    return loaded;
  }

  const maxInventory = (loaded) => Number(loaded.MaxInventory) || 100;

  function pushItem(player, item) {
    if (!Number.isInteger(player.NextId)) player.NextId = (player.Items || []).reduce((max, entry) => Math.max(max, Number(entry.Id) || 0), 0) + 1;
    player.Items = player.Items || [];
    player.Items.push({ ...item, Id: player.NextId });
    player.NextId += 1;
  }

  // ---- shop ----------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('shop')
      .setDescription('The cosmetic shop: list items, or buy one')
      .addStringOption((o) => o.setName('item').setDescription('Item number or name to buy (leave empty to list)'))
      .addBooleanOption((o) => o.setName('preview').setDescription('Only look at the item, do not buy')),
    async (interaction) => {
      const loaded = shopData(interaction);
      if (!loaded) return null;
      const S = loaded.Shop;
      if (!S.Enabled) return fail(interaction, 'The shop is currently disabled.');
      const query = (interaction.options.getString('item') || '').trim().toLowerCase();
      if (!query) {
        // Cards (with pictures) for the first 10; Discord allows 10 per message. The rest stay as text.
        const embeds = S.Items.slice(0, 10).map((item, index) => {
          const card = new EmbedBuilder().setColor(0x2b9348).setDescription(`**${index + 1}. ${item.Emoji} ${item.Name}** — ${num(item.Price)}\n${item.Description}`);
          const thumb = images.peekShop(item.Name) || images.emoji(item.Emoji);
          if (thumb) card.setThumbnail(thumb);
          return card;
        });
        const rest = S.Items.slice(10).map((item, index) => `${index + 11}. ${item.Emoji} **${item.Name}** — ${num(item.Price)} (${item.Description})`);
        return interaction.reply({ content: `🛍️ **Shop** (show your wealth)${rest.length ? `\nMore:\n${rest.join('\n')}` : ''}\nBuy with \`/items shop item:<number>\`, look closer with \`preview:true\`. Items are cosmetic only.`, embeds, flags: EPHEMERAL });
      }
      const index = Number(query);
      const item = Number.isInteger(index) ? S.Items[index - 1] : S.Items.find((entry) => entry.Name.toLowerCase().startsWith(query));
      if (!item) return fail(interaction, 'Item not found. Use `/items shop` to see the list.');
      if (interaction.options.getBoolean('preview')) {
        return interaction.reply(withPicture(`${item.Emoji} **${item.Name}** — ${num(item.Price)} coins\n${item.Description}`, { image: await images.shop(item.Name), thumb: images.emoji(item.Emoji) }, true));
      }
      const wait = onCooldown(interaction.user.id, 'shop');
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      const out = store.edit(interaction.user.id, (player) => {
        if ((player.Balance || 0) < item.Price) return { error: `${item.Name} costs ${num(item.Price)} coins. You have ${num(player.Balance || 0)}.` };
        if ((player.Items || []).length >= maxInventory(loaded)) return { error: 'Your inventory is full! Sell something first with `/sell`.' };
        player.Balance -= item.Price;
        pushItem(player, { Name: item.Name, RarityKey: 'shop', RarityName: 'Shop Item', Emoji: item.Emoji, Wear: 'N/A', WearAbbr: 'N/A', StatTrak: false, Value: item.Price, CaseName: 'Shop', Favorite: false });
        return { balance: player.Balance };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(withPicture(`✅ ${interaction.user} bought ${item.Emoji} **${item.Name}** for ${num(item.Price)} coins!\n${item.Description}\nBalance: ${num(out.result.balance)}`, { image: await images.shop(item.Name), thumb: images.emoji(item.Emoji) }));
    },
  );

  add(new SlashCommandBuilder().setName('shopinv').setDescription('Your shop collection'), async (interaction) => {
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const owned = (found.data.Items || []).filter((item) => item.RarityKey === 'shop' || item.CaseName === 'Shop');
    if (owned.length === 0) return interaction.reply({ content: "🛍️ You don't own any shop items yet. Buy one with `/items shop`!", flags: EPHEMERAL });
    const total = owned.reduce((sum, item) => sum + (Number(item.Value) || 0), 0);
    const lines = owned.slice(0, 40).map((item) => `${item.Emoji} ${item.Name} (worth ${num(item.Value)})`);
    return interaction.reply({ content: `🛍️ **Your shop collection** (${owned.length})\n${lines.join('\n')}${owned.length > 40 ? `\n…and ${owned.length - 40} more` : ''}\nTotal value: ${num(total)}`, flags: EPHEMERAL });
  });

  // ---- cars ----------------------------------------------------------------
  const carOf = (D, item) => (item.RarityKey === 'shop' ? D.Cars.find((car) => car.Name === item.Name) : undefined);
  const modsOf = (D, item) => D.Mods.filter((mod) => item.Car && item.Car.Mods && item.Car.Mods[mod.Key]);
  const illegalCount = (D, item) => modsOf(D, item).filter((mod) => mod.Illegal).length;
  const decayOf = (D, item, car) => modsOf(D, item).reduce((decay, mod) => decay * mod.Decay, car.Decay);
  const modPrice = (D, car, mod) => Math.max(D.ModMinPrice, Math.floor(car.Price * mod.Rate));

  // Brings wear and resale value up to date (same maths as the script).
  function refresh(D, item, car) {
    if (!item.Car) item.Car = { Cond: 100, Stamp: Math.floor(Date.now() / 1000), Mods: {} };
    const state = item.Car;
    state.Mods = state.Mods || {};
    const now = Math.floor(Date.now() / 1000);
    const hours = Math.min(Math.max((now - (state.Stamp || now)) / 3600, 0), D.MaxCatchUpHours);
    state.Stamp = now;
    state.Cond = Math.max(0, (typeof state.Cond === 'number' ? state.Cond : 100) - hours * decayOf(D, item, car));
    let value = car.Price * D.Resale * (0.5 + (0.5 * state.Cond) / 100);
    for (const mod of modsOf(D, item)) if (!mod.Illegal) value += modPrice(D, car, mod) * D.ModResale;
    item.Value = Math.max(1, Math.floor(value));
  }

  function carsOf(D, data, touch) {
    const list = [];
    for (const item of data.Items || []) {
      const car = carOf(D, item);
      if (!car) continue;
      if (touch) refresh(D, item, car);
      else if (!item.Car) item.Car = { Cond: 100, Stamp: Math.floor(Date.now() / 1000), Mods: {} };
      list.push({ item, car });
    }
    return list;
  }

  function effective(D, entry, kind) {
    let bonus = entry.car[kind];
    for (const mod of modsOf(D, entry.item)) bonus += mod[kind];
    return (bonus * entry.item.Car.Cond) / 100;
  }

  function activeEntry(D, list) {
    const driven = list.find((entry) => entry.item.Car.Active);
    if (driven) return driven;
    let best = null;
    let bestBonus = 0;
    for (const entry of list) {
      if (illegalCount(D, entry.item) === 0) {
        const bonus = effective(D, entry, 'Getaway');
        if (bonus > bestBonus) { best = entry; bestBonus = bonus; }
      }
    }
    return best;
  }

  function findOwned(D, list, query) {
    const text = String(query || '').trim().toLowerCase();
    if (!text) return list.find((entry) => entry.item.Car.Active) || null;
    const number = Number(text);
    if (Number.isInteger(number)) return list[number - 1] || null;
    return list.find((entry) => entry.car.Name.toLowerCase().includes(text)) || null;
  }

  const perk = (car) => `+${pct(car.Getaway)} getaway, +${pct(car.Pursuit)} pursuit`;

  add(
    new SlashCommandBuilder()
      .setName('dealership')
      .setDescription('Car dealership: list cars, or buy one')
      .addStringOption((o) => o.setName('buy').setDescription('Car number or name to buy'))
      .addIntegerOption((o) => o.setName('page').setDescription('Page of the list').setMinValue(1))
      .addBooleanOption((o) => o.setName('preview').setDescription('Only look at the car (with a photo), do not buy')),
    async (interaction) => {
      const loaded = shopData(interaction);
      if (!loaded) return null;
      const D = loaded.Dealership;
      if (!D.Enabled) return fail(interaction, 'The dealership is closed.');
      const query = (interaction.options.getString('buy') || '').trim().toLowerCase();
      if (!query) {
        const pages = Math.ceil(D.Cars.length / D.PerPage);
        const page = Math.min(interaction.options.getInteger('page') || 1, pages);
        // One small card per car, with its photo when it is already known.
        const embeds = [];
        for (let i = (page - 1) * D.PerPage; i < Math.min(D.Cars.length, page * D.PerPage, (page - 1) * D.PerPage + 10); i += 1) {
          const car = D.Cars[i];
          const card = new EmbedBuilder().setColor(0x2b9348).setDescription(`**${i + 1}. ${car.Emoji} ${car.Name}** — ${num(car.Price)}\n${perk(car)}, wear ${car.Decay}/h`);
          const photo = images.peekCar(car.Name);
          if (photo) card.setThumbnail(photo);
          embeds.push(card);
        }
        return interaction.reply({ content: `🚘 **Dealership** (page ${page} of ${pages}): buy with \`/auto dealership buy:<number|name>\`, look closer with \`preview:true\`. Your cars: \`/auto garage\`. Wear is condition lost per hour.`, embeds, flags: EPHEMERAL });
      }
      const number = Number(query);
      const car = Number.isInteger(number) ? D.Cars[number - 1] : D.Cars.find((entry) => entry.Name.toLowerCase().includes(query));
      if (!car) return fail(interaction, 'Car not found. Use `/auto dealership` to see the list.');
      if (interaction.options.getBoolean('preview')) {
        const image = await images.car(car.Name);
        return interaction.reply(withPicture(`${car.Emoji} **${car.Name}** — ${num(car.Price)} coins\n${car.Description}\n${perk(car)}, wear ${car.Decay}/h`, { image }, true));
      }
      const wait = onCooldown(interaction.user.id, 'shop');
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      const out = store.edit(interaction.user.id, (player) => {
        if ((player.Balance || 0) < car.Price) return { error: `The ${car.Name} costs ${num(car.Price)} coins. You have ${num(player.Balance || 0)}.` };
        if ((player.Items || []).length >= maxInventory(loaded)) return { error: 'Your inventory is full! Sell something first with `/sell`.' };
        player.Balance -= car.Price;
        pushItem(player, {
          Name: car.Name, RarityKey: 'shop', RarityName: 'Car', Emoji: car.Emoji, Wear: 'N/A', WearAbbr: 'N/A', StatTrak: false,
          Value: Math.floor(car.Price * D.Resale), CaseName: 'Shop', Favorite: false,
          Car: { Cond: 100, Stamp: Math.floor(Date.now() / 1000), Mods: {} },
        });
        return { balance: player.Balance };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      const image = await images.car(car.Name);
      return interaction.reply(withPicture(`🔑 ${interaction.user} bought a ${car.Emoji} **${car.Name}** for ${num(car.Price)} coins! (${perk(car)})\nBalance: ${num(out.result.balance)}`, { image }));
    },
  );

  add(new SlashCommandBuilder().setName('garage').setDescription('Your cars, their condition and mods'), async (interaction) => {
    const loaded = shopData(interaction);
    if (!loaded) return null;
    const D = loaded.Dealership;
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const list = carsOf(D, JSON.parse(JSON.stringify(found.data)), true);
    if (list.length === 0) return interaction.reply({ content: '🚘 Your garage is empty. Visit `/auto dealership`.', flags: EPHEMERAL });
    const lines = list.map((entry, index) => {
      const state = entry.item.Car;
      const mods = modsOf(D, entry.item).map((mod) => (mod.Illegal ? '🏴 ' : '') + mod.Name).join(', ') || 'stock';
      return `${index + 1}. ${entry.car.Emoji} **${entry.car.Name}**${state.Active ? ' 🔑' : ''} ${Math.floor(state.Cond + 0.5)}% [${mods}]${state.Cond <= 0 ? ' ❌ broken' : ''}`;
    });
    const using = activeEntry(D, list);
    const foot = using
      ? `\nUsing the ${using.car.Name} | Getaway +${pct(using.item.Car.Cond > 0 ? effective(D, using, 'Getaway') : 0)} | Pursuit +${pct(using.item.Car.Cond > 0 ? effective(D, using, 'Pursuit') : 0)}`
      : '';
    const image = using ? await images.car(using.car.Name) : null;
    return interaction.reply(withPicture(`🚘 **Your garage**\n${lines.join('\n')}${foot}\n\`/auto drive\` to switch, \`/auto mechanic\` to repair and upgrade.`, { image }, true));
  });

  add(
    new SlashCommandBuilder().setName('drive').setDescription('Pick the car that is used').addStringOption((o) => o.setName('car').setDescription('Garage number or car name').setRequired(true)),
    async (interaction) => {
      const loaded = shopData(interaction);
      if (!loaded) return null;
      const D = loaded.Dealership;
      const query = interaction.options.getString('car');
      const out = store.edit(interaction.user.id, (player) => {
        const list = carsOf(D, player, true);
        if (list.length === 0) return { error: "You don't own a car. Visit `/auto dealership`." };
        const entry = findOwned(D, list, query);
        if (!entry) return { error: 'Car not found. See `/auto garage` for the numbers.' };
        if (entry.item.Car.Cond <= 0) return { error: `The ${entry.car.Name} is broken down. Fix it at the \`/auto mechanic\`.` };
        for (const other of list) delete other.item.Car.Active;
        entry.item.Car.Active = true;
        return { name: entry.car.Name, illegal: illegalCount(D, entry.item) };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      const { name, illegal } = out.result;
      const image = await images.car(name);
      return interaction.reply(withPicture(`🔑 ${interaction.user} is driving the **${name}**.${illegal > 0 ? ` 🚨 Its illegal mods keep the police on you (${illegal} wanted ${illegal === 1 ? 'star' : 'stars'}) while you drive it.` : ''}`, { image }));
    },
  );

  add(new SlashCommandBuilder().setName('park').setDescription('Stop driving your car'), async (interaction) => {
    const loaded = shopData(interaction);
    if (!loaded) return null;
    const D = loaded.Dealership;
    const out = store.edit(interaction.user.id, (player) => {
      for (const entry of carsOf(D, player, true)) delete entry.item.Car.Active;
      return {};
    });
    if (out.error) return fail(interaction, out.error);
    return interaction.reply(`🅿️ ${interaction.user} parked up.`);
  });

  // /mechanic and /chopshop share the code, only the mods differ.
  function garageShop(name, description, illegal) {
    const place = illegal ? 'chop shop' : 'mechanic';
    const limitKey = illegal ? 'MaxIllegal' : 'MaxLegal';
    const choices = illegal ? ['list', 'install', 'strip'] : ['list', 'install', 'repair'];
    const entry = add(
      new SlashCommandBuilder()
        .setName(name)
        .setDescription(description)
        .addStringOption((o) => o.setName('action').setDescription('What to do (default: list the mods)').addChoices(...choices.map((c) => ({ name: c, value: c }))))
        .addStringOption((o) => o.setName('mod').setDescription('Mod to install').setAutocomplete(true))
        .addStringOption((o) => o.setName('car').setDescription('Garage number or car name (default: the car you drive)')),
      async (interaction) => {
        const loaded = shopData(interaction);
        if (!loaded) return null;
        const D = loaded.Dealership;
        if (!D.Enabled) return fail(interaction, 'The garage is closed.');
        const action = interaction.options.getString('action') || 'list';
        const carQuery = interaction.options.getString('car');
        if (action === 'list') {
          const lines = D.Mods.filter((mod) => mod.Illegal === illegal).map((mod) => {
            const wear = mod.Decay < 1 ? `wears ${pct(1 - mod.Decay)} slower` : mod.Decay > 1 ? `wears ${pct(mod.Decay - 1)} faster` : 'no extra wear';
            return `\`${mod.Key}\` **${mod.Name}** (+${pct(mod.Getaway)} getaway, +${pct(mod.Pursuit)} pursuit, ${wear})`;
          });
          return interaction.reply({
            content: `${illegal ? '🏴 **Chop shop**' : '🔧 **Mechanic**'}\n${lines.join('\n')}\n\`/${name} action:install mod:<mod> car:<car>\` (up to ${D[limitKey]} per car, priced as a share of the car's price). ${illegal ? '`action:strip` removes illegal mods for free. They wear the car faster, can fail on a job and keep you wanted while you drive it.' : '`action:repair` fixes wear.'}`,
            flags: EPHEMERAL,
          });
        }
        const wait = onCooldown(interaction.user.id, 'shop');
        if (wait) return fail(interaction, `Please wait ${wait}s.`);
        const modKey = (interaction.options.getString('mod') || '').trim().toLowerCase();
        const out = store.edit(interaction.user.id, (player) => {
          const list = carsOf(D, player, true);
          const entry = findOwned(D, list, carQuery);
          if (!entry) return { error: `Pick a car with its garage number or name, or \`/auto drive\` one first (see \`/auto garage\`).` };
          const state = entry.item.Car;
          if (action === 'repair') {
            const missing = 100 - state.Cond;
            if (missing < 0.5) return { error: `The ${entry.car.Name} is already in perfect shape.` };
            const cost = Math.max(D.MinRepair, Math.ceil((entry.car.Price * D.RepairRate * missing) / 100));
            if ((player.Balance || 0) < cost) return { error: `Fixing the ${entry.car.Name} costs ${num(cost)} coins. You have ${num(player.Balance || 0)}.` };
            player.Balance -= cost;
            state.Cond = 100;
            state.Stamp = Math.floor(Date.now() / 1000);
            refresh(D, entry.item, entry.car);
            return { text: `🔧 ${interaction.user}'s ${entry.car.Name} was repaired for ${num(cost)} coins and is at 100%.` };
          }
          if (action === 'strip') {
            for (const mod of D.Mods) if (mod.Illegal) delete state.Mods[mod.Key];
            refresh(D, entry.item, entry.car);
            return { text: `🏴 The illegal mods were stripped off the ${entry.car.Name}.` };
          }
          const mod = D.Mods.find((m) => m.Key === modKey && m.Illegal === illegal);
          if (!mod) return { error: `Unknown mod. Use \`/${name}\` to see the list.` };
          if (state.Mods[mod.Key]) return { error: `The ${entry.car.Name} already has ${mod.Name}.` };
          const fitted = modsOf(D, entry.item).filter((other) => other.Illegal === illegal).length;
          if (fitted >= D[limitKey]) return { error: `The ${entry.car.Name} already has ${D[limitKey]} ${illegal ? 'illegal' : 'legal'} mods.` };
          const price = modPrice(D, entry.car, mod);
          if ((player.Balance || 0) < price) return { error: `${mod.Name} costs ${num(price)} coins for the ${entry.car.Name}. You have ${num(player.Balance || 0)}.` };
          player.Balance -= price;
          state.Mods[mod.Key] = true;
          refresh(D, entry.item, entry.car);
          return { text: `${illegal ? '🏴' : '🔧'} ${interaction.user} fitted ${mod.Name} to the ${entry.car.Name} for ${num(price)} coins.${illegal ? ' 🚨 Drive it and you stay wanted.' : ''}` };
        });
        if (out.error) return fail(interaction, out.error);
        if (out.result.error) return fail(interaction, out.result.error);
        return interaction.reply(out.result.text);
      },
    );
    entry.autocomplete = async (interaction) => {
      const loaded = game.get();
      const typed = String(interaction.options.getFocused() || '').toLowerCase();
      if (!loaded || !loaded.Dealership) return interaction.respond([]);
      return interaction.respond(
        loaded.Dealership.Mods.filter((mod) => mod.Illegal === illegal && (mod.Key.includes(typed) || mod.Name.toLowerCase().includes(typed))).map((mod) => ({ name: mod.Name, value: mod.Key })),
      );
    };
    return place;
  }

  garageShop('mechanic', 'Legal car repairs and upgrades', false);
  garageShop('chopshop', 'Illegal car upgrades', true);
};
