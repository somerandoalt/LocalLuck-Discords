'use strict';
// Souvenir packages (the script's !packages, !package, !souvenir). Packages,
// grades, stages, events and teams come from botdata.json (Souvenir). Seasonal
// packages (Overpass) follow the same calendar as seasonal cases.

const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const skinimages = require('../core/images');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const events = require('../core/events');
const seasons = require('./seasons');

// The skin picture for the best drop (never waits more than 2.5 seconds).
async function pictureOf(item, pattern) {
  try {
    return await Promise.race([skinimages.imageFor(item, pattern ? pattern.TierName : null), new Promise((resolve) => setTimeout(() => resolve(null), 2500))]);
  } catch (error) {
    return null;
  }
}

function withImage(image, item, content) {
  if (!image) return content;
  return { content, embeds: [new EmbedBuilder().setColor(0xc8a951).setImage(image).setTitle(String(item.Name || '').slice(0, 250)).setFooter({ text: `${item.Wear || ''} ${item.SouvenirEvent || ''}`.trim() || 'Souvenir' })] };
}

const pct = (fraction) => `${(fraction * 100).toFixed(2)}%`;

module.exports = function register({ add, num, onCooldown, fail, itemLabel }) {
  const souvenirData = () => {
    const loaded = game.get();
    return loaded && loaded.Souvenir && loaded.Souvenir.Packages ? loaded : null;
  };
  const missing = (interaction) => fail(interaction, 'The Souvenir data is not available yet. Run `!exportbot` in the script.');
  const onSale = (loaded) => seasons.onSale(loaded, 'Package', loaded.Souvenir.Order, loaded.Souvenir.Packages);
  const priceOf = (pkg, event) => Math.max(1, Math.floor(pkg.Price * (event ? event.Mult : 1) + 0.5));

  const packageAutocomplete = async (interaction) => {
    const loaded = souvenirData();
    if (!loaded) return interaction.respond([]);
    const focused = interaction.options.getFocused(true);
    const typed = String(focused.value || '').toLowerCase();
    if (focused.name === 'event') {
      return interaction.respond(
        loaded.Souvenir.Events.filter((event) => event.Key.includes(typed) || event.Name.toLowerCase().includes(typed))
          .slice(0, 25)
          .map((event) => ({ name: `${event.Name} (x${event.Mult})`.slice(0, 100), value: event.Key })),
      );
    }
    return interaction.respond(
      onSale(loaded)
        .filter((key) => key.includes(typed) || loaded.Souvenir.Packages[key].Name.toLowerCase().includes(typed))
        .slice(0, 25)
        .map((key) => ({ name: `${loaded.Souvenir.Packages[key].Name} (${num(loaded.Souvenir.Packages[key].Price)})`.slice(0, 100), value: key })),
    );
  };

  add(new SlashCommandBuilder().setName('packages').setDescription('List the Souvenir packages and their prices'), async (interaction) => {
    const loaded = souvenirData();
    if (!loaded) return missing(interaction);
    if (!loaded.Souvenir.Enabled) return fail(interaction, 'Souvenir packages are turned off.');
    const lines = onSale(loaded).map((key) => `\`${key}\` ${loaded.Souvenir.Packages[key].Name} — ${num(loaded.Souvenir.Packages[key].Price)}`);
    return interaction.reply(`🏆 **Souvenir packages**\n${lines.join('\n') || 'None on sale right now.'}\nOpen one with \`/store package\`. \`/store souvenir events\` and \`/store souvenir odds\` list the rest.`);
  });

  const openEntry = add(
    new SlashCommandBuilder()
      .setName('package')
      .setDescription('Buy and open a Souvenir package')
      .addStringOption((o) => o.setName('package').setDescription('Which package').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('event').setDescription('Event (changes price and value); leave empty for a random one').setAutocomplete(true))
      .addIntegerOption((o) => o.setName('count').setDescription('How many to open at once').setMinValue(1).setMaxValue(25)),
    async (interaction) => {
      const loaded = souvenirData();
      if (!loaded) return missing(interaction);
      const S = loaded.Souvenir;
      if (!S.Enabled) return fail(interaction, 'Souvenir packages are turned off.');
      const found = game.findPackage(loaded, interaction.options.getString('package'));
      if (!found) return fail(interaction, 'Unknown package. See `/store packages`.');
      const blocked = seasons.seasonBlock(loaded, 'Package', found.key, found.def);
      if (blocked) return fail(interaction, blocked);

      let event = null;
      const eventText = interaction.options.getString('event');
      if (eventText) {
        const result = game.findEvent(loaded, eventText);
        if (!result.event) return fail(interaction, result.fits && result.fits.length > 1 ? `More than one event fits: ${result.fits.map((e) => e.key || e.Key).join(', ')}` : 'Unknown event. `/store souvenir events` lists them.');
        event = result.event;
      }
      const count = interaction.options.getInteger('count') || 1;
      const maxOpens = S.MaxOpens || 10;
      if (count > maxOpens) return fail(interaction, `You can open between 1 and ${maxOpens} packages at once.`);

      const roblox = store.robloxOf(interaction.user.id);
      const luck = (roblox ? host.luckOf(roblox) : 0) + events.luckLevel() + require('../core/serverevents').luckFor(interaction.guildId);
      const bypass = roblox ? host.bypassOf(roblox) : {};
      const wait = bypass.Cooldowns ? 0 : onCooldown(interaction.user.id, 'souvenir');
      if (wait) return fail(interaction, `Please wait ${wait}s.`);

      const each = priceOf(found.def, event);
      const cost = each * count;
      let forcedUses = 0;
      const outcome = store.edit(interaction.user.id, (player) => {
        if (cost > player.Balance) return { error: `${count}x ${found.def.Name} costs ${num(cost)} coins. You have ${num(player.Balance)}.` };
        const items = [];
        for (let i = 0; i < count; i += 1) {
          const forced = roblox ? host.forcedFor(roblox, 'Case') : null;
          let item = null;
          // A forced drop only counts when it asks for a grade, name or wear.
          if (forced && (forced.Rarity || forced.Name || forced.Wear) && (forced.Left < 0 || forced.Left > forcedUses)) {
            item = game.rollSouvenir(loaded, found.def, event, forced);
            if (item) forcedUses += 1;
          }
          item = item || host.luckyRoll(luck, () => game.rollSouvenir(loaded, found.def, event), (candidate) => (candidate ? candidate.Value : 0));
          if (!item) return { error: 'That package is empty right now.' };
          items.push(item);
        }
        player.Balance -= cost;
        return { items, ...store.addItems(player, items, store.capFor(interaction.user.id, loaded.MaxInventory)) };
      });
      if (outcome.error) return fail(interaction, outcome.error);
      if (outcome.result.error) return fail(interaction, outcome.result.error);
      for (let i = 0; i < forcedUses; i += 1) host.useForce(roblox, 'Case');

      const { items, autoSold } = outcome.result;
      const best = items.reduce((a, b) => (b.Value > a.Value ? b : a));
      const note = autoSold > 0 ? ` (${autoSold} auto-sold, inventory full)` : '';
      const balance = `Balance: ${num(outcome.data.Balance)}`;
      if (count === 1) {
        const banner = found.def.Highlight && found.def.Highlight[best.Name] ? `${found.def.Highlight[best.Name]} ` : '';
        const pattern = game.patternOf(loaded, best);
        return interaction.reply(
          withImage(
            await pictureOf(best, pattern),
            best,
            `🏆 ${interaction.user} opens ${found.def.Name}\n${banner}${best.Emoji} ${best.RarityName}: ${itemLabel(best)} | Worth: ${num(best.Value)}${note} | ${balance}\n` +
              `🏆 ${best.SouvenirEvent} - ${best.SouvenirStage}: ${best.SouvenirTeams} (Souvenir, gold stickers)` +
              (pattern ? `\n🎨 Pattern: **${pattern.Emoji || ''} ${game.patternLabel(loaded, best)}**` : ''),
          ),
        );
      }
      const total = items.reduce((sum, item) => sum + item.Value, 0);
      const net = total - cost;
      return interaction.reply(
        withImage(
          await pictureOf(best, game.patternOf(loaded, best)),
          best,
          `🏆 ${interaction.user} opened ${count}x ${found.def.Name} (cost ${num(cost)}) | Best: ${best.Emoji} ${itemLabel(best)} worth ${num(best.Value)} | Total: ${num(total)} (${net >= 0 ? '+' : ''}${num(net)})${note} | ${balance}`,
        ),
      );
    },
  );
  openEntry.autocomplete = packageAutocomplete;

  const souvenirEntry = add(
    new SlashCommandBuilder()
      .setName('souvenir')
      .setDescription('Your Souvenir skins, the events, or a package\'s odds')
      .addStringOption((o) =>
        o.setName('show').setDescription('What to show (default: your Souvenir skins)').addChoices({ name: 'My Souvenir skins', value: 'mine' }, { name: 'Events', value: 'events' }, { name: 'Odds', value: 'odds' }),
      )
      .addStringOption((o) => o.setName('package').setDescription('For odds: which package').setAutocomplete(true)),
    async (interaction) => {
      const show = interaction.options.getString('show') || 'mine';
      const loaded = souvenirData();
      if (show === 'mine') {
        const found = store.view(interaction.user.id);
        if (found.error) return fail(interaction, found.error);
        const items = (found.data.Items || []).filter((item) => item.Souvenir).sort((a, b) => b.Value - a.Value);
        if (items.length === 0) return interaction.reply({ content: '🏆 You have no Souvenir skins yet. Try `/store package`.', flags: 64 });
        const total = items.reduce((sum, item) => sum + item.Value, 0);
        const best = items.slice(0, 5).map((item) => `\`${item.Id}\` ${itemLabel(item)} — ${num(item.Value)}`);
        return interaction.reply({ content: `🏆 **${items.length} Souvenir skins** worth ${num(total)}\n${best.join('\n')}\n\`/items showcase\` shows the match of one.`, flags: 64 });
      }
      if (!loaded) return missing(interaction);
      const S = loaded.Souvenir;
      if (show === 'events') {
        const parts = S.Events.map((event) => `\`${event.Key}\` x${event.Mult}`);
        return interaction.reply(`🏆 **Events:** ${parts.join(' | ')}\nAn event changes the package price and the skin value by its x number. Leave it out for a random event at the normal price.`);
      }
      const found = game.findPackage(loaded, interaction.options.getString('package') || S.Order[0]) || game.findPackage(loaded, S.Order[0]);
      if (!found) return missing(interaction);
      const grades = game.souvenirGrades(S, found.def);
      const total = grades.reduce((sum, tier) => sum + tier.Weight, 0);
      const stageTotal = S.Stages.reduce((sum, stage) => sum + stage.Weight, 0);
      return interaction.reply(
        `🏆 **${found.def.Name} odds**\n${grades.map((tier) => `${tier.Emoji} ${pct(tier.Weight / total)}`).join(' | ')}\n` +
          `Match stage: ${S.Stages.map((stage) => `${stage.Name} ${pct(stage.Weight / stageTotal)} (x${stage.Mult})`).join(' | ')}`,
      );
    },
  );
  souvenirEntry.autocomplete = packageAutocomplete;
};
