'use strict';
// 21 (blackjack), played completely inside the bot: it does not need the Roblox
// script to be running. Same rules as the script: bet taken when dealt, endless
// shoe, dealer stands on 17, a win pays 1:1, a natural 3:2, a tie returns the bet,
// no split / insurance / surrender. Hit / Stand / Double are buttons.

const crypto = require('crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const events = require('../core/events');

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
const DEFAULTS = { Pays: 1.5, HitsSoft17: false, Timeout: 120 };

const hands = new Map(); // discordId -> hand
const notices = new Map(); // discordId -> text about a hand that stood by itself
const lastDeal = new Map();

const cardText = (card) => RANKS[card.r - 1] + SUITS[card.s];
const cardsText = (cards) => cards.map(cardText).join(' ');

function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    if (card.r === 1) {
      aces += 1;
      total += 11;
    } else if (card.r >= 10) total += 10;
    else total += card.r;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces -= 1;
  }
  return { total, soft: aces > 0 };
}

const totalText = (cards) => {
  const { total, soft } = handValue(cards);
  return soft ? `soft ${total}` : String(total);
};
const isNatural = (cards) => cards.length === 2 && handValue(cards).total === 21;
const randomCard = () => ({ r: crypto.randomInt(1, 14), s: crypto.randomInt(0, 4) });

// Favoured players (see /rig) get the best of several draws, the dealer the worst.
function deal(luck, cards, forDealer) {
  const card = host.luckyRoll(luck, randomCard, (candidate) => {
    const total = handValue([...cards, candidate]).total;
    if (forDealer) return total > 21 ? 100 : 22 - total;
    return total > 21 ? 0 : total;
  });
  cards.push(card);
}

module.exports = function register({ add, num, fail, checkBet }) {
  const settings = () => {
    const loaded = game.get();
    return { ...DEFAULTS, ...((loaded && loaded.Blackjack) || {}) };
  };

  function stateText(name, hand, reveal) {
    const dealer = reveal ? `${cardsText(hand.dealer)} (${totalText(hand.dealer)})` : `${cardText(hand.dealer[0])} ?`;
    return `🃏 **21** | ${name}: ${cardsText(hand.cards)} (${totalText(hand.cards)}) | Dealer: ${dealer}`;
  }

  // Pays out and closes the hand. outcome: win, blackjack, push or lose.
  function settle(discordId, hand, outcome, name) {
    hands.delete(discordId);
    const cfg = settings();
    let profit = 0;
    if (outcome === 'win') profit = hand.bet;
    if (outcome === 'blackjack') profit = Math.floor(hand.bet * cfg.Pays);
    profit = events.weekendBoost(profit, 'Bets');
    const back = outcome === 'lose' ? 0 : hand.bet + profit;
    let balance = null;
    if (back > 0) {
      const out = store.editRoblox(hand.roblox, (data) => {
        data.Balance = (data.Balance || 0) + back;
      });
      balance = out.data.Balance;
    }
    let result;
    if (outcome === 'blackjack') result = `🎉 BLACKJACK! You won ${num(profit)}`;
    else if (outcome === 'win') result = `✅ You won ${num(profit)}`;
    else if (outcome === 'push') result = '🤝 Push, bet returned';
    else if (handValue(hand.cards).total > 21) result = `💥 Bust! You lost ${num(hand.bet)}`;
    else result = `💥 Dealer wins, you lost ${num(hand.bet)}`;
    if (balance === null) balance = (store.readPlayer(hand.roblox) || {}).Balance || 0;
    return `${stateText(name, hand, true)} | ${result}\nBalance: ${num(balance)}`;
  }

  // The dealer plays out, then the hand is settled.
  function finish(discordId, hand, name) {
    const cfg = settings();
    for (;;) {
      const { total, soft } = handValue(hand.dealer);
      if (total > 17 || (total === 17 && !(soft && cfg.HitsSoft17))) break;
      deal(hand.luck, hand.dealer, true);
    }
    const mine = handValue(hand.cards).total;
    const theirs = handValue(hand.dealer).total;
    if (theirs > 21 || mine > theirs) return settle(discordId, hand, 'win', name);
    if (mine < theirs) return settle(discordId, hand, 'lose', name);
    return settle(discordId, hand, 'push', name);
  }

  function buttons(discordId, hand) {
    const found = store.view(discordId);
    const canDouble = hand.cards.length === 2 && !found.error && found.data.Balance >= hand.bet;
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`bj:${discordId}:hit`).setLabel('Hit').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`bj:${discordId}:stand`).setLabel('Stand').setStyle(ButtonStyle.Secondary),
    );
    if (canDouble) row.addComponents(new ButtonBuilder().setCustomId(`bj:${discordId}:double`).setLabel('Double').setStyle(ButtonStyle.Success));
    return [row];
  }

  const showHand = (discordId, hand, name) => ({
    content: `${stateText(name, hand, false)} | Bet ${num(hand.bet)}`,
    components: buttons(discordId, hand),
  });

  // Hands left idle stand by themselves.
  setInterval(() => {
    const cfg = settings();
    for (const [discordId, hand] of hands) {
      if (Date.now() - hand.last > cfg.Timeout * 1000) {
        try {
          notices.set(discordId, `⌛ Your last hand took too long and stood by itself:\n${finish(discordId, hand, store.nameOf(hand.roblox) || 'You')}`);
        } catch (error) {
          hands.delete(discordId);
        }
      }
    }
  }, 10000).unref();

  function send(interaction, payload) {
    if (interaction.isButton()) return interaction.update(payload);
    return interaction.reply(payload);
  }

  function name(interaction) {
    return interaction.member && interaction.member.displayName ? interaction.member.displayName : interaction.user.username;
  }

  // /blackjack ---------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('blackjack')
      .setDescription('Play a hand of 21 against the dealer')
      .addStringOption((o) => o.setName('bet').setDescription('100, 1k, half, all (leave empty to see your open hand)')),
    async (interaction) => {
      const discordId = interaction.user.id;
      const who = name(interaction);
      const note = notices.get(discordId);
      notices.delete(discordId);

      const open = hands.get(discordId);
      if (open) {
        open.last = Date.now();
        const payload = showHand(discordId, open, who);
        if (interaction.options.getString('bet')) payload.content = `❌ You're already in a hand.\n${payload.content}`;
        return interaction.reply(payload);
      }
      if (note && !interaction.options.getString('bet')) return interaction.reply({ content: note, flags: MessageFlags.Ephemeral });

      const text = interaction.options.getString('bet');
      if (!text) return fail(interaction, 'Start a hand with `/blackjack bet:100` (or `half`, `all`, `1k`).');

      const roblox = store.robloxOf(discordId);
      if (!roblox) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const bypass = host.bypassOf(roblox);
      if (!bypass.Cooldowns && Date.now() - (lastDeal.get(discordId) || 0) < 3000) return fail(interaction, 'Please wait a few seconds between hands.');

      let bet = 0;
      const out = store.edit(discordId, (data) => {
        const checked = checkBet(text, data.Balance, bypass.MaxBet);
        if (checked.error) return { error: checked.error };
        data.Balance -= checked.bet; // taken now so it can't be spent while the hand is open
        bet = checked.bet;
        return {};
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      lastDeal.set(discordId, Date.now());

      const hand = { roblox, bet, luck: host.luckOf(roblox), cards: [], dealer: [], last: Date.now() };
      deal(hand.luck, hand.cards, false);
      deal(hand.luck, hand.dealer, true);
      deal(hand.luck, hand.cards, false);
      deal(hand.luck, hand.dealer, true);
      hands.set(discordId, hand);

      const playerNatural = isNatural(hand.cards);
      const dealerNatural = isNatural(hand.dealer);
      if (playerNatural || dealerNatural) {
        const outcome = playerNatural && dealerNatural ? 'push' : playerNatural ? 'blackjack' : 'lose';
        return interaction.reply({ content: settle(discordId, hand, outcome, who), components: [] });
      }
      return interaction.reply(showHand(discordId, hand, who));
    },
  );

  // Buttons ------------------------------------------------------------------------
  module.exports.onComponent = async (interaction) => {
    const [kind, owner, action] = interaction.customId.split(':');
    if (kind !== 'bj') return false;
    if (interaction.user.id !== owner) {
      await interaction.reply({ content: '❌ This is not your hand.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const hand = hands.get(owner);
    const who = name(interaction);
    if (!hand) {
      await interaction.update({ content: `${interaction.message.content}\n*(this hand is over)*`, components: [] });
      return true;
    }
    hand.last = Date.now();

    if (action === 'hit') {
      deal(hand.luck, hand.cards, false);
      const { total } = handValue(hand.cards);
      if (total > 21) await send(interaction, { content: settle(owner, hand, 'lose', who), components: [] });
      else if (total === 21) await send(interaction, { content: finish(owner, hand, who), components: [] });
      else await send(interaction, showHand(owner, hand, who));
    } else if (action === 'stand') {
      await send(interaction, { content: finish(owner, hand, who), components: [] });
    } else if (action === 'double') {
      let paid = false;
      store.editRoblox(hand.roblox, (data) => {
        if (hand.cards.length === 2 && data.Balance >= hand.bet) {
          data.Balance -= hand.bet;
          paid = true;
        }
      });
      if (!paid) {
        await interaction.reply({ content: `❌ You need ${num(hand.bet)} coins to double down, and only on your first two cards.`, flags: MessageFlags.Ephemeral });
        return true;
      }
      hand.bet *= 2;
      deal(hand.luck, hand.cards, false);
      if (handValue(hand.cards).total > 21) await send(interaction, { content: settle(owner, hand, 'lose', who), components: [] });
      else await send(interaction, { content: finish(owner, hand, who), components: [] });
    }
    return true;
  };
};
