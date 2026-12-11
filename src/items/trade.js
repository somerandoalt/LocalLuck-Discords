'use strict';
// Trading between two linked players, natively in the bot. /trade asks someone;
// when they accept, a panel with buttons lets each side offer coins and items
// (by inventory id), remove things, and confirm. Any change to an offer cancels
// both confirmations. Everything is checked again when the trade completes.
// Pulls (Umamusume, limited, Doki) can be offered too: one copy per entry, moved
// between the two players' collections.

const crypto = require('crypto');
const { SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');

const REQUEST_TIMEOUT = 60 * 1000;
const IDLE_TIMEOUT = 180 * 1000;
const MAX_ITEMS = 8;
const EPHEMERAL = MessageFlags.Ephemeral;

module.exports = function register({ add, num, fail, itemLabel }) {
  const trades = new Map(); // tradeId -> trade
  const busy = new Map(); // discordId -> tradeId (accepted trades only)

  const maxInventory = () => {
    const loaded = game.get();
    return (loaded && Number(loaded.MaxInventory)) || 100;
  };

  function parseAmount(text, balance) {
    const t = String(text || '').trim().toLowerCase().replace(/,/g, '');
    if (t === 'all' || t === 'max') return balance;
    if (t === 'half') return Math.floor(balance / 2);
    const match = t.match(/^(\d+(?:\.\d+)?)([kmb])?$/);
    if (!match) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[match[2]] || 1;
    return Math.floor(Number(match[1]) * mult);
  }

  function end(trade) {
    trades.delete(trade.id);
    for (const side of [trade.a, trade.b]) if (busy.get(side.discord) === trade.id) busy.delete(side.discord);
  }

  const expired = (trade) => Date.now() - trade.last > (trade.status === 'pending' ? REQUEST_TIMEOUT : IDLE_TIMEOUT);
  const sideOf = (trade, discordId) => (trade.a.discord === discordId ? trade.a : trade.b.discord === discordId ? trade.b : null);
  const otherOf = (trade, side) => (side === trade.a ? trade.b : trade.a);

  // Pull games from the script's export.
  const gachas = () => {
    const loaded = game.get();
    return (loaded && loaded.Gachas && loaded.Gachas.List) || {};
  };

  const ownedPull = (data, pull) => Number((((data.Collections || {})[pull.gacha] || {}).Owned || {})[pull.name]) || 0;
  const pullLabel = (pull) => `${(gachas()[pull.gacha] || {}).Emoji || '🎴'} ${pull.name}`;

  // "uma gold ship" or "doki Monika (Piano)" -> { gacha, name } or { error }.
  function findPull(text) {
    const match = String(text || '').trim().match(/^(\S+)\s+(.+)$/);
    const list = gachas();
    const key = match ? Object.keys(list).find((k) => k === match[1].toLowerCase() || k.startsWith(match[1].toLowerCase())) : null;
    if (!key) return { error: `start with the pull game (${Object.keys(list).join(', ') || 'uma, limited, doki'}), then the name` };
    const query = match[2].trim().toLowerCase();
    const names = Object.values(list[key].Pool || {}).flat();
    const exact = names.find((name) => name.toLowerCase() === query);
    const partial = names.filter((name) => name.toLowerCase().includes(query));
    if (exact) return { gacha: key, name: exact };
    if (partial.length === 1) return { gacha: key, name: partial[0] };
    return { error: partial.length > 1 ? `"${match[2]}" matches several: ${partial.slice(0, 4).join(', ')}` : `no ${key} pull called "${match[2]}"` };
  }

  function offerText(trade, side) {
    const view = store.view(side.discord);
    const items = view.error ? [] : view.data.Items || [];
    const parts = [];
    if (side.offer.coins > 0) parts.push(`💰 ${num(side.offer.coins)} coins`);
    for (const id of side.offer.items) {
      const item = items.find((entry) => entry.Id === id);
      if (item) parts.push(`\`#${item.Id}\` ${itemLabel(item)} (${num(item.Value)})`);
    }
    for (const pull of side.offer.pulls) parts.push(pullLabel(pull));
    return `📤 <@${side.discord}>${trade.ready.has(side.discord) ? ' ✅' : ''} offers: ${parts.length ? parts.join(', ') : 'nothing yet'}`;
  }

  function panel(trade, note) {
    const id = trade.id;
    const button = (key, label, style) => new ButtonBuilder().setCustomId(`trade:${key}:${id}`).setLabel(label).setStyle(style);
    return {
      content: `🤝 **Trade** <@${trade.a.discord}> ⇄ <@${trade.b.discord}>\n${offerText(trade, trade.a)}\n${offerText(trade, trade.b)}${note ? `\n${note}` : ''}\nBoth players press **Confirm** to finish. Changing an offer clears the confirmations.`,
      components: [
        new ActionRowBuilder().addComponents(button('coins', 'Offer coins', ButtonStyle.Secondary), button('items', 'Offer items', ButtonStyle.Secondary), button('pulls', 'Offer pulls', ButtonStyle.Secondary), button('rem', 'Remove', ButtonStyle.Secondary)),
        new ActionRowBuilder().addComponents(button('ok', 'Confirm', ButtonStyle.Success), button('cancel', 'Cancel trade', ButtonStyle.Danger)),
      ],
      allowedMentions: { parse: [] },
    };
  }

  const closed = (text) => ({ content: text, components: [], allowedMentions: { parse: [] } });

  // Drops anything from an offer that the owner no longer has.
  function prune(side) {
    const view = store.view(side.discord);
    if (view.error) return 1;
    let removed = 0;
    if (side.offer.coins > (view.data.Balance || 0)) {
      side.offer.coins = 0;
      removed += 1;
    }
    const have = new Set((view.data.Items || []).map((item) => item.Id));
    const kept = side.offer.items.filter((id) => have.has(id));
    removed += side.offer.items.length - kept.length;
    side.offer.items = kept;
    // A pull offered more times than it is owned loses the extra entries.
    const counted = new Map();
    const keptPulls = side.offer.pulls.filter((pull) => {
      const key = `${pull.gacha}:${pull.name}`;
      counted.set(key, (counted.get(key) || 0) + 1);
      return counted.get(key) <= ownedPull(view.data, pull);
    });
    removed += side.offer.pulls.length - keptPulls.length;
    side.offer.pulls = keptPulls;
    return removed;
  }

  function execute(trade) {
    const { a, b } = trade;
    if (prune(a) + prune(b) > 0) {
      trade.ready.clear();
      return { note: '⚠️ Something offered is no longer available and was removed. Check the offers, then confirm again.' };
    }
    const viewA = store.view(a.discord);
    const viewB = store.view(b.discord);
    const limit = maxInventory();
    for (const [side, view, other] of [[a, viewA, b], [b, viewB, a]]) {
      if ((view.data.Items || []).length - side.offer.items.length + other.offer.items.length > limit) {
        trade.ready.clear();
        return { note: `❌ <@${side.discord}> doesn't have enough inventory space for this trade (max ${limit} items).` };
      }
    }
    const take = (view, ids) => (view.data.Items || []).filter((item) => ids.includes(item.Id)).map((item) => JSON.parse(JSON.stringify(item)));
    const fromA = take(viewA, a.offer.items);
    const fromB = take(viewB, b.offer.items);
    const apply = (view, side, other, incoming) => {
      store.editRoblox(
        view.roblox,
        (data) => {
          data.Items = (data.Items || []).filter((item) => !side.offer.items.includes(item.Id));
          data.Balance = Math.max(0, (data.Balance || 0) + other.offer.coins - side.offer.coins);
          store.addItems(data, incoming.map(({ Id, Favorite, ...rest }) => rest), 0);
          // Pulls move between the two collections (the pity counters stay put).
          data.Collections = data.Collections && typeof data.Collections === 'object' ? data.Collections : {};
          const shelf = (gacha) => {
            const found = data.Collections[gacha] || { Owned: {}, Pity: 0, Pulls: 0 };
            found.Owned = found.Owned || {};
            data.Collections[gacha] = found;
            return found.Owned;
          };
          for (const pull of side.offer.pulls) {
            const owned = shelf(pull.gacha);
            if ((owned[pull.name] || 0) > 1) owned[pull.name] -= 1;
            else delete owned[pull.name];
          }
          for (const pull of other.offer.pulls) {
            const owned = shelf(pull.gacha);
            owned[pull.name] = (owned[pull.name] || 0) + 1;
          }
        },
        { drop: true },
      );
    };
    apply(viewA, a, b, fromB);
    apply(viewB, b, a, fromA);
    return {
      done: `✅ **Trade complete** between <@${a.discord}> and <@${b.discord}>!\n📦 <@${a.discord}> gave: ${[a.offer.coins > 0 ? `💰 ${num(a.offer.coins)}` : '', ...fromA.map(itemLabel), ...a.offer.pulls.map(pullLabel)].filter(Boolean).join(', ') || 'nothing'}\n📦 <@${b.discord}> gave: ${[b.offer.coins > 0 ? `💰 ${num(b.offer.coins)}` : '', ...fromB.map(itemLabel), ...b.offer.pulls.map(pullLabel)].filter(Boolean).join(', ') || 'nothing'}`,
    };
  }

  add(
    new SlashCommandBuilder()
      .setName('trade')
      .setDescription('Trade coins, items and pulls with another linked player')
      .addUserOption((o) => o.setName('user').setDescription('Who to trade with').setRequired(true)),
    async (interaction) => {
      const target = interaction.options.getUser('user');
      if (target.bot || target.id === interaction.user.id) return fail(interaction, 'Pick another player.');
      const mine = store.view(interaction.user.id);
      if (mine.error) return fail(interaction, mine.error);
      const theirs = store.view(target.id);
      if (theirs.error) return fail(interaction, 'They have not linked a Roblox account.');
      for (const id of [interaction.user.id, target.id]) {
        const open = trades.get(busy.get(id));
        if (open && !expired(open)) return fail(interaction, id === interaction.user.id ? 'You are already in a trade. Finish or cancel it first.' : 'They are already in a trade.');
      }
      const trade = {
        id: crypto.randomBytes(4).toString('hex'),
        status: 'pending',
        last: Date.now(),
        ready: new Set(),
        a: { discord: interaction.user.id, offer: { coins: 0, items: [], pulls: [] } },
        b: { discord: target.id, offer: { coins: 0, items: [], pulls: [] } },
      };
      trades.set(trade.id, trade);
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`trade:acc:${trade.id}`).setLabel('Accept').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`trade:dec:${trade.id}`).setLabel('Decline').setStyle(ButtonStyle.Danger),
      );
      return interaction.reply({ content: `🤝 ${interaction.user} wants to trade with ${target}. They have 60 seconds to accept.`, components: [row], allowedMentions: { users: [target.id] } });
    },
  );

  function modal(key, id, title, label, placeholder) {
    return new ModalBuilder()
      .setCustomId(`trade:m${key}:${id}`)
      .setTitle(title)
      .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('v').setLabel(label).setPlaceholder(placeholder).setStyle(TextInputStyle.Short).setRequired(true)));
  }

  module.exports.onComponent = async (interaction) => {
    if (!interaction.customId.startsWith('trade:')) return false;
    const [, action, id] = interaction.customId.split(':');
    const trade = trades.get(id);
    const reply = (text) => interaction.reply({ content: text, flags: EPHEMERAL });
    if (!trade) {
      await reply('❌ This trade is over.');
      return true;
    }
    const side = sideOf(trade, interaction.user.id);
    if (!side) {
      await reply('❌ This is not your trade.');
      return true;
    }
    if (expired(trade)) {
      end(trade);
      await interaction.update(closed('⌛ The trade timed out.'));
      return true;
    }

    // Request buttons
    if (trade.status === 'pending') {
      if (action === 'dec' || (action === 'cancel')) {
        end(trade);
        await interaction.update(closed(`🚫 <@${trade.b.discord}> declined the trade request (or <@${trade.a.discord}> withdrew it).`));
        return true;
      }
      if (action === 'acc') {
        if (side !== trade.b) {
          await reply('❌ Only the player who was asked can accept.');
          return true;
        }
        for (const player of [trade.a, trade.b]) {
          const other = trades.get(busy.get(player.discord));
          if (other && other !== trade && !expired(other)) {
            end(trade);
            await interaction.update(closed('❌ One of you is already in another trade.'));
            return true;
          }
        }
        trade.status = 'active';
        trade.last = Date.now();
        busy.set(trade.a.discord, trade.id);
        busy.set(trade.b.discord, trade.id);
        await interaction.update(panel(trade));
        return true;
      }
      await reply('❌ The request has not been accepted yet.');
      return true;
    }

    // Opening a form
    if (interaction.isButton()) {
      if (action === 'coins') await interaction.showModal(modal('coins', id, 'Offer coins', 'Coins (0 takes them back)', 'e.g. 500, 1k, half, all'));
      else if (action === 'items') await interaction.showModal(modal('items', id, 'Offer items', 'Item ids from /inv, or "last"', 'e.g. 12, 15'));
      else if (action === 'pulls') await interaction.showModal(modal('pulls', id, 'Offer pulls', 'Game then name, commas between several', 'e.g. uma Gold Ship, doki Monika (Piano)'));
      else if (action === 'rem') await interaction.showModal(modal('rem', id, 'Remove from offer', 'Item ids, "coins", "pulls" or "all"', 'e.g. 12'));
      else if (action === 'cancel') {
        end(trade);
        await interaction.update(closed(`🚫 <@${interaction.user.id}> cancelled the trade.`));
      } else if (action === 'ok') {
        trade.last = Date.now();
        trade.ready.add(side.discord);
        if (trade.ready.size < 2) {
          await interaction.update(panel(trade, `⏳ Waiting for <@${otherOf(trade, side).discord}> to confirm.`));
          return true;
        }
        const outcome = execute(trade);
        if (outcome.done) {
          end(trade);
          await interaction.update(closed(outcome.done));
        } else {
          await interaction.update(panel(trade, outcome.note));
        }
      }
      return true;
    }

    // Form answers
    if (interaction.isModalSubmit()) {
      const value = interaction.fields.getTextInputValue('v');
      const view = store.view(side.discord);
      if (view.error) {
        await reply(`❌ ${view.error}`);
        return true;
      }
      const items = view.data.Items || [];
      const offer = side.offer;
      let note = '';
      let changed = false;
      const ids = () =>
        value
          .split(/[\s,]+/)
          .map((part) => part.replace(/^#/, '').toLowerCase())
          .filter(Boolean)
          .map((part) => (part === 'last' ? (items[items.length - 1] || {}).Id : Number(part)));

      if (action === 'mcoins') {
        const amount = parseAmount(value, view.data.Balance || 0);
        if (amount === null) note = '❌ Use a number like `500`, `1k`, `half` or `all`.';
        else if (amount > (view.data.Balance || 0)) note = `❌ You only have ${num(view.data.Balance || 0)} coins.`;
        else {
          offer.coins = amount;
          changed = true;
        }
      } else if (action === 'mitems') {
        const problems = [];
        for (const itemId of ids()) {
          const item = items.find((entry) => entry.Id === itemId);
          if (!item) problems.push(`#${itemId} not found`);
          else if (offer.items.includes(itemId)) problems.push(`#${itemId} already offered`);
          else if (offer.items.length >= MAX_ITEMS) problems.push(`max ${MAX_ITEMS} items per side`);
          else {
            offer.items.push(itemId);
            changed = true;
          }
        }
        if (problems.length) note = `⚠️ ${problems.join(', ')}.`;
      } else if (action === 'mpulls') {
        const problems = [];
        for (const part of value.split(',').map((entry) => entry.trim()).filter(Boolean)) {
          const pull = findPull(part);
          if (pull.error) problems.push(pull.error);
          else if (offer.pulls.length >= MAX_ITEMS) problems.push(`max ${MAX_ITEMS} pulls per side`);
          else if (offer.pulls.filter((entry) => entry.gacha === pull.gacha && entry.name === pull.name).length >= ownedPull(view.data, pull)) {
            problems.push(ownedPull(view.data, pull) > 0 ? `you have no more copies of ${pull.name}` : `you don't own ${pull.name}`);
          } else {
            offer.pulls.push(pull);
            changed = true;
          }
        }
        if (problems.length) note = `⚠️ ${problems.join('; ')}.`;
      } else if (action === 'mrem') {
        const word = value.trim().toLowerCase();
        if (word === 'all') {
          changed = offer.coins > 0 || offer.items.length > 0 || offer.pulls.length > 0;
          offer.coins = 0;
          offer.items = [];
          offer.pulls = [];
        } else if (word === 'pulls' || word === 'pull') {
          changed = offer.pulls.length > 0;
          offer.pulls = [];
        } else if (word === 'coins' || word === 'coin') {
          changed = offer.coins > 0;
          offer.coins = 0;
        } else {
          for (const itemId of ids()) {
            const index = offer.items.indexOf(itemId);
            if (index >= 0) {
              offer.items.splice(index, 1);
              changed = true;
            }
          }
        }
        if (!changed) note = '⚠️ Nothing to remove.';
      }
      trade.last = Date.now();
      if (changed && trade.ready.size > 0) {
        trade.ready.clear();
        note = `${note ? `${note}\n` : ''}↩️ The offer changed, so both players need to confirm again.`;
      }
      if (interaction.isFromMessage()) await interaction.update(panel(trade, note));
      else await reply(note || 'Done.');
      return true;
    }
    return true;
  };
};
