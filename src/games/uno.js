'use strict';
// UNO (the script's !uno). Same 108 card deck and rules: Skip, Reverse, Draw Two,
// Wild, Wild Draw Four with challenges, drawing one card and playing it or
// passing, calling UNO on the last card and being caught, computer players
// (up to 3), a turn timer that makes a slow player draw and skip, and a lobby
// that closes if nobody starts it. One game per channel. The table is public in
// the channel; each player's hand is private and played with buttons and menus.

const crypto = require('crypto');
const { SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags } = require('discord.js');

const U = { MaxPlayers: 8, MaxBots: 3, TurnSeconds: 120, LobbySeconds: 300, BotDelay: 2, MaxGameSeconds: 1800 };
const COLORS = ['red', 'yellow', 'green', 'blue'];
const EMOJI = { red: '🟥', yellow: '🟨', green: '🟩', blue: '🟦', wild: '🌈' };
const VNAME = { 0: 'Zero', 1: 'One', 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine', skip: 'Skip', reverse: 'Reverse', draw2: 'Draw Two', wild: 'Wild', wild4: 'Wild Draw Four' };
const VORDER = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'skip', 'reverse', 'draw2', 'wild', 'wild4'];
const BOT_NAMES = ['Robo One', 'Robo Two', 'Robo Three'];

const games = new Map(); // channelId -> game
const of = new Map(); // userId -> game
const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const cardText = (card) => (card.C === 'wild' ? `${EMOJI.wild} ${VNAME[card.V]}` : `${EMOJI[card.C]} ${cap(card.C)} ${VNAME[card.V]}`);

function newDeck() {
  const deck = [];
  let id = 0;
  const push = (C, V) => deck.push({ id: (id += 1), C, V });
  for (const color of COLORS) {
    push(color, '0');
    for (let n = 1; n <= 9; n += 1) {
      push(color, String(n));
      push(color, String(n));
    }
    for (const value of ['skip', 'reverse', 'draw2']) {
      push(color, value);
      push(color, value);
    }
  }
  for (let i = 0; i < 4; i += 1) {
    push('wild', 'wild');
    push('wild', 'wild4');
  }
  return deck;
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const playable = (game, card) => card.C === 'wild' || card.C === game.color || card.V === game.top.V;
const nextIndex = (game, from, steps) => (((from + game.dir * steps) % game.seats.length) + game.seats.length) % game.seats.length;

function sortedHand(seat) {
  return [...seat.hand].sort((a, b) => (a.C === b.C ? VORDER.indexOf(a.V) - VORDER.indexOf(b.V) : a.C < b.C ? -1 : 1));
}

function handText(seat) {
  const groups = new Map();
  for (const card of sortedHand(seat)) {
    if (!groups.has(card.C)) groups.set(card.C, []);
    groups.get(card.C).push(VNAME[card.V]);
  }
  const parts = [...groups].map(([color, names]) => `${EMOJI[color]} ${color === 'wild' ? 'Wild cards' : cap(color)}: ${names.join(', ')}`);
  return `🃏 Your hand (${seat.hand.length} cards) - ${parts.join(' | ')}`;
}

function statusText(game) {
  const order = game.seats.map((seat, index) => `${index === game.turn ? '👉 ' : ''}${seat.name} (${seat.hand.length})`);
  return `🎴 Top card: ${cardText(game.top)} | Colour: ${EMOJI[game.color]} ${game.color} | Direction: ${game.dir === 1 ? 'forward' : 'reversed'} | Deck: ${game.draw.length}\n${order.join(' > ')}`;
}

const tableButtons = (game) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`uno:hand:${game.channelId}`).setLabel('My hand / play').setEmoji('🃏').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`uno:catch:${game.channelId}`).setLabel('Catch UNO').setEmoji('🚨').setStyle(ButtonStyle.Danger),
  );

async function say(game, text, components) {
  try {
    await game.channel.send({ content: text, components: components || [] });
  } catch (error) {
    // Missing channel permissions: the game still runs, the table just stays quiet.
  }
}

function clearTimers(game) {
  clearTimeout(game.timer);
  clearTimeout(game.lobbyTimer);
  clearTimeout(game.maxTimer);
}

function destroy(game, reason) {
  game.over = true;
  clearTimers(game);
  if (games.get(game.channelId) === game) games.delete(game.channelId);
  for (const seat of game.seats) if (of.get(seat.id) === game) of.delete(seat.id);
  if (reason) say(game, reason);
}

function drawCards(game, seat, count) {
  const got = [];
  for (let i = 0; i < count; i += 1) {
    if (game.draw.length === 0) {
      const keep = game.discard.pop();
      game.draw = shuffle(game.discard);
      game.discard = [keep];
    }
    const card = game.draw.pop();
    if (!card) break;
    seat.hand.push(card);
    got.push(card);
  }
  return got;
}

function schedule(game) {
  clearTimeout(game.timer);
  game.timer = setTimeout(() => {
    if (game.over) return;
    const seat = game.seats[game.turn];
    if (seat && !seat.bot) {
      say(game, `⏰ ${seat.name} took too long, so they draw a card and are skipped.`);
      drawCards(game, seat, game.pending ? 4 : 1);
      game.pending = null;
      game.drawn = null;
      game.turn = nextIndex(game, game.turn, 1);
      startTurn(game);
    }
  }, U.TurnSeconds * 1000);
  game.timer.unref();
}

function startTurn(game) {
  if (game.over) return;
  const seat = game.seats[game.turn];
  schedule(game);
  const line =
    game.pending && game.pending.victim === game.turn
      ? `🌈 ${seat.name} must **Challenge** the Wild Draw Four or **Draw** to take four cards.`
      : `🎴 ${seat.name}${seat.bot ? '' : ` (<@${seat.id}>)`}, it is your turn. Press **My hand / play**.`;
  say(game, `${statusText(game)}\n${line}`, [tableButtons(game)]);
  if (seat.bot) {
    const token = (game.token = (game.token || 0) + 1);
    const timer = setTimeout(() => {
      if (!game.over && game.token === token) {
        try {
          botTurn(game);
        } catch (error) {
          console.error('UNO bot failed:', error);
        }
      }
    }, U.BotDelay * 1000);
    timer.unref();
  }
}

function winner(game, seat) {
  say(game, `🏆 **UNO!** ${seat.name} played their last card and wins the game! 🎉`);
  destroy(game);
}

function playCard(game, index, card, color, called) {
  const seat = game.seats[index];
  seat.hand = seat.hand.filter((held) => held !== card);
  const oldColor = game.color;
  const bluff = card.V === 'wild4' && seat.hand.some((held) => held.C === oldColor);
  game.discard.push(card);
  game.top = card;
  game.color = card.C === 'wild' ? color : card.C;
  game.drawn = null;
  game.window = null;
  seat.called = false;
  let text = `${seat.name} played ${cardText(card)}`;
  if (card.C === 'wild') text += ` and chose ${EMOJI[game.color]} ${game.color}`;
  say(game, `${text}.`);
  if (seat.hand.length === 0) return winner(game, seat);
  if (seat.hand.length === 1) {
    if (called || seat.bot) say(game, `📣 ${seat.name} calls UNO!`);
    else game.window = { index };
  }
  const count = game.seats.length;
  if (card.V === 'reverse') {
    game.dir = -game.dir;
    say(game, '🔁 Direction reversed.');
    game.turn = count === 2 ? nextIndex(game, index, 2) : nextIndex(game, index, 1);
  } else if (card.V === 'skip') {
    say(game, `🚫 ${game.seats[nextIndex(game, index, 1)].name} is skipped.`);
    game.turn = nextIndex(game, index, 2);
  } else if (card.V === 'draw2') {
    const victim = game.seats[nextIndex(game, index, 1)];
    drawCards(game, victim, 2);
    say(game, `➕ ${victim.name} draws two cards and is skipped.`);
    game.turn = nextIndex(game, index, 2);
  } else if (card.V === 'wild4') {
    const victimIndex = nextIndex(game, index, 1);
    game.turn = victimIndex;
    game.pending = { victim: victimIndex, from: index, bluff };
  } else game.turn = nextIndex(game, index, 1);
  startTurn(game);
}

function bestColor(seat) {
  const counts = {};
  for (const card of seat.hand) if (card.C !== 'wild') counts[card.C] = (counts[card.C] || 0) + 1;
  let best = null;
  for (const color of COLORS) if (counts[color] && (!best || counts[color] > counts[best])) best = color;
  return best || COLORS[crypto.randomInt(0, 4)];
}

function botTurn(game) {
  const index = game.turn;
  const seat = game.seats[index];
  if (!seat || !seat.bot) return null;
  if (game.pending) {
    const victim = game.pending.victim;
    game.pending = null;
    drawCards(game, seat, 4);
    say(game, `➕ ${seat.name} takes four cards.`);
    game.turn = nextIndex(game, victim, 1);
    return startTurn(game);
  }
  const choose = () => {
    let best = null;
    let rank = -1;
    for (const card of seat.hand) {
      if (!playable(game, card)) continue;
      let value = 1;
      if (card.C === 'wild') value = card.V === 'wild4' ? 0 : 0.5;
      else if (['draw2', 'skip', 'reverse'].includes(card.V)) value = 3;
      else if (card.C === game.color) value = 2;
      if (value > rank) {
        best = card;
        rank = value;
      }
    }
    return best;
  };
  let card = choose();
  if (!card) {
    const got = drawCards(game, seat, 1);
    say(game, `${seat.name} draws a card.`);
    card = got[0];
    if (!card || !playable(game, card)) {
      game.turn = nextIndex(game, index, 1);
      return startTurn(game);
    }
  }
  return playCard(game, index, card, card.C === 'wild' ? bestColor(seat) : null, true);
}

function beginGame(game) {
  game.state = 'playing';
  clearTimeout(game.lobbyTimer);
  game.maxTimer = setTimeout(() => !game.over && destroy(game, '⌛ The UNO game ran too long and was ended.'), U.MaxGameSeconds * 1000);
  game.maxTimer.unref();
  game.draw = shuffle(newDeck());
  for (const seat of game.seats) {
    seat.hand = [];
    drawCards(game, seat, 7);
  }
  let top = game.draw.pop();
  while (top.V === 'wild4') {
    game.draw.unshift(top);
    top = game.draw.pop();
  }
  game.discard = [top];
  game.top = top;
  game.color = top.C === 'wild' ? COLORS[crypto.randomInt(0, 4)] : top.C;
  game.turn = 0;
  game.dir = 1;
  const lines = [`🎴 **UNO starts!** Players: ${game.seats.map((seat) => seat.name).join(', ')}. Everyone gets seven cards. Press **My hand / play** to see yours (only you can see it).`];
  if (top.C === 'wild') lines.push(`🌈 The first card is Wild, so the starting colour is ${EMOJI[game.color]} ${game.color}.`);
  else if (top.V === 'skip') {
    lines.push('🚫 The first card is a Skip, so the first player is skipped.');
    game.turn = nextIndex(game, 0, 1);
  } else if (top.V === 'reverse') {
    lines.push('🔁 The first card is a Reverse, so play goes the other way.');
    game.dir = -1;
    game.turn = game.seats.length === 2 ? 1 : game.seats.length - 1;
  } else if (top.V === 'draw2') {
    drawCards(game, game.seats[0], 2);
    lines.push(`➕ The first card is Draw Two, so ${game.seats[0].name} draws two cards and is skipped.`);
    game.turn = nextIndex(game, 0, 1);
  }
  say(game, lines.join('\n'));
  startTurn(game);
}

// The private hand with the menus and buttons the player can use right now.
function handView(game, seat) {
  const myTurn = game.state === 'playing' && game.seats[game.turn] === seat;
  const rows = [];
  let note = '';
  if (game.state === 'playing') {
    if (myTurn) {
      if (game.pending && game.pending.victim === game.turn) note = '\n🌈 A Wild Draw Four was played on you: **Challenge** it, or **Draw** four cards.';
      else if (game.drawn) note = `\n🎴 You drew ${cardText(game.drawn)}. Play it or pass.`;
      else note = '\n🎴 Your turn. Pick a card to play, or draw.';
      const options = [];
      const seen = new Set();
      if (!game.pending) {
        for (const card of sortedHand(seat)) {
          if (!playable(game, card) || (game.drawn && game.drawn !== card)) continue;
          const key = `${card.C}:${card.V}`;
          if (seen.has(key)) continue;
          seen.add(key);
          options.push({ label: `${cap(card.C === 'wild' ? '' : card.C)} ${VNAME[card.V]}`.trim().slice(0, 100), value: String(card.id), emoji: EMOJI[card.C] });
        }
      }
      if (options.length > 0) rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`uno:play:${game.channelId}`).setPlaceholder('Play a card').addOptions(options.slice(0, 25))));
    } else {
      note = `\n⏳ Waiting for ${game.seats[game.turn].name}.`;
    }
    const buttons = [];
    if (myTurn && game.pending && game.pending.victim === game.turn) buttons.push(new ButtonBuilder().setCustomId(`uno:chal:${game.channelId}`).setLabel('Challenge').setEmoji('⚔️').setStyle(ButtonStyle.Danger));
    if (myTurn && !game.drawn) buttons.push(new ButtonBuilder().setCustomId(`uno:draw:${game.channelId}`).setLabel(game.pending ? 'Draw four' : 'Draw').setEmoji('🎴').setStyle(ButtonStyle.Primary));
    if (myTurn && game.drawn) buttons.push(new ButtonBuilder().setCustomId(`uno:pass:${game.channelId}`).setLabel('Pass').setStyle(ButtonStyle.Secondary));
    buttons.push(
      new ButtonBuilder().setCustomId(`uno:uno:${game.channelId}`).setLabel(seat.called ? 'UNO called ✓' : 'Call UNO').setEmoji('📣').setStyle(seat.called ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`uno:refresh:${game.channelId}`).setLabel('Refresh').setStyle(ButtonStyle.Secondary),
    );
    rows.push(new ActionRowBuilder().addComponents(buttons));
  }
  return { content: `${statusText(game)}\n${handText(seat)}${note}`, components: rows };
}

function lobbyText(game) {
  return `🎴 **UNO lobby** (${game.seats.length}/${U.MaxPlayers}): ${game.seats.map((seat) => seat.name).join(', ')}\nPress **Join**, or the host can add \`/games uno action:bot\` (up to ${U.MaxBots}) and press **Start**. The lobby closes after ${U.LobbySeconds / 60} minutes.`;
}

const lobbyButtons = (game) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`uno:join:${game.channelId}`).setLabel('Join').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`uno:start:${game.channelId}`).setLabel('Start').setStyle(ButtonStyle.Primary),
  );

function addSeat(game, user, botName) {
  const seat = botName ? { id: `bot:${botName}`, name: botName, bot: true, hand: [] } : { id: user.id, name: user.displayName || user.username, bot: false, hand: [] };
  game.seats.push(seat);
  if (!seat.bot) of.set(user.id, game);
  return seat;
}

module.exports = function register({ add }) {
  const priv = (content) => ({ content, flags: MessageFlags.Ephemeral });

  add(
    new SlashCommandBuilder()
      .setName('uno')
      .setDescription('Play UNO in this channel: open a lobby, join, add computer players, start')
      .addStringOption((o) =>
        o.setName('action').setDescription('What to do (default: open a lobby, or show the table)').addChoices(
          { name: 'Open a lobby / show the table', value: 'open' },
          { name: 'Join the lobby', value: 'join' },
          { name: 'Add a computer player (host)', value: 'bot' },
          { name: 'Start the game (host)', value: 'start' },
          { name: 'Leave', value: 'leave' },
          { name: 'End the game (host)', value: 'end' },
        ),
      ),
    async (interaction) => {
      const action = interaction.options.getString('action') || 'open';
      const channelId = interaction.channelId;
      const game = games.get(channelId);
      const user = interaction.user;
      const mine = of.get(user.id);
      if (action === 'open') {
        if (game) return interaction.reply(priv(game.state === 'lobby' ? lobbyText(game) : statusText(game)));
        if (mine) return interaction.reply(priv('🎴 You are already in an UNO game in another channel. Leave it first.'));
        if (!interaction.channel) return interaction.reply(priv('🎴 UNO needs a channel the bot can post in.'));
        const created = { channelId, channel: interaction.channel, owner: user.id, seats: [], state: 'lobby', dir: 1, token: 0 };
        games.set(channelId, created);
        addSeat(created, user);
        created.lobbyTimer = setTimeout(() => !created.over && created.state === 'lobby' && destroy(created, '⌛ The UNO lobby closed because nobody started it.'), U.LobbySeconds * 1000);
        created.lobbyTimer.unref();
        return interaction.reply({ content: lobbyText(created), components: [lobbyButtons(created)] });
      }
      if (!game) return interaction.reply(priv('🎴 There is no UNO game in this channel. Open one with `/games uno`.'));
      const seat = game.seats.find((s) => s.id === user.id);
      if (action === 'join') {
        if (game.state !== 'lobby') return interaction.reply(priv('🎴 That game already started.'));
        if (seat) return interaction.reply(priv('🎴 You are already in.'));
        if (mine) return interaction.reply(priv('🎴 You are already in an UNO game in another channel.'));
        if (game.seats.length >= U.MaxPlayers) return interaction.reply(priv('🎴 The lobby is full.'));
        addSeat(game, user);
        return interaction.reply(`🎴 ${user.displayName} joined UNO.\n${lobbyText(game)}`);
      }
      if (action === 'leave') {
        if (!seat) return interaction.reply(priv('🎴 You are not in this game.'));
        if (game.state === 'lobby') {
          if (game.owner === user.id) {
            destroy(game);
            return interaction.reply('🎴 The host left, so the UNO lobby closed.');
          }
          game.seats = game.seats.filter((s) => s !== seat);
          of.delete(user.id);
          return interaction.reply(`🎴 ${user.displayName} left the lobby.`);
        }
        const index = game.seats.indexOf(seat);
        game.discard.push(...seat.hand);
        const wasTurn = game.turn === index;
        game.seats.splice(index, 1);
        of.delete(user.id);
        if (game.seats.filter((s) => !s.bot).length === 0 || game.seats.length < 2) {
          destroy(game, `🎴 ${user.displayName} left and the game ended.`);
          return interaction.reply('🎴 You left the game.');
        }
        if (index < game.turn) game.turn -= 1;
        game.turn %= game.seats.length;
        if (game.window && game.window.index >= game.seats.length) game.window = null;
        say(game, `🎴 ${user.displayName} left the game and their cards went back to the pile.`);
        if (wasTurn) {
          game.pending = null;
          game.drawn = null;
          startTurn(game);
        }
        return interaction.reply('🎴 You left the game.');
      }
      if (game.owner !== user.id) return interaction.reply(priv('🎴 Only the host can do that.'));
      if (action === 'end') {
        destroy(game, '🎴 The host ended the UNO game.');
        return interaction.reply('🎴 Ended.');
      }
      if (game.state !== 'lobby') return interaction.reply(priv('🎴 The game already started.'));
      if (action === 'bot') {
        if (game.seats.length >= U.MaxPlayers) return interaction.reply(priv('🎴 The lobby is full.'));
        const bots = game.seats.filter((s) => s.bot).length;
        if (bots >= U.MaxBots) return interaction.reply(priv(`🎴 At most ${U.MaxBots} computer players.`));
        addSeat(game, null, BOT_NAMES[bots]);
        return interaction.reply(`🤖 ${BOT_NAMES[bots]} joined.\n${lobbyText(game)}`);
      }
      if (game.seats.length < 2) return interaction.reply(priv('🎴 You need at least two players. Add a computer player with `/games uno action:bot`.'));
      await interaction.reply('🎴 Starting…');
      return beginGame(game);
    },
  );

  module.exports.onComponent = async (interaction) => {
    if (!interaction.customId.startsWith('uno:')) return false;
    const [, act, channelId, extra] = interaction.customId.split(':');
    const game = games.get(channelId);
    const user = interaction.user;
    if (!game) {
      await interaction.reply(priv('🎴 That UNO game is over.'));
      return true;
    }
    const seat = game.seats.find((s) => s.id === user.id);
    if (act === 'join') {
      if (game.state !== 'lobby') await interaction.reply(priv('🎴 That game already started.'));
      else if (seat) await interaction.reply(priv('🎴 You are already in.'));
      else if (of.get(user.id)) await interaction.reply(priv('🎴 You are already in an UNO game in another channel.'));
      else if (game.seats.length >= U.MaxPlayers) await interaction.reply(priv('🎴 The lobby is full.'));
      else {
        addSeat(game, user);
        await interaction.reply(`🎴 ${user.displayName} joined UNO.\n${lobbyText(game)}`);
      }
      return true;
    }
    if (act === 'start') {
      if (game.owner !== user.id) await interaction.reply(priv('🎴 Only the host can start.'));
      else if (game.state !== 'lobby') await interaction.reply(priv('🎴 Already started.'));
      else if (game.seats.length < 2) await interaction.reply(priv('🎴 You need at least two players. Add a computer player with `/games uno action:bot`.'));
      else {
        await interaction.reply('🎴 Starting…');
        beginGame(game);
      }
      return true;
    }
    if (!seat) {
      await interaction.reply(priv('🎴 You are not in this game.'));
      return true;
    }
    if (game.state !== 'playing') {
      await interaction.reply(priv('🎴 The game has not started yet.'));
      return true;
    }
    if (act === 'hand') {
      await interaction.reply({ ...handView(game, seat), flags: MessageFlags.Ephemeral });
      return true;
    }
    if (act === 'catch') {
      const window = game.window;
      if (!window || game.seats[window.index] === seat) return interaction.reply(priv('🎴 There is nobody to catch right now.')).then(() => true);
      const caught = game.seats[window.index];
      game.window = null;
      drawCards(game, caught, 2);
      await interaction.reply(`🚨 ${seat.name} caught ${caught.name} without calling UNO! ${caught.name} draws two cards.`);
      return true;
    }
    if (act === 'uno') {
      if (seat.hand.length === 2 || (game.window && game.seats[game.window.index] === seat)) {
        seat.called = true;
        if (game.window && game.seats[game.window.index] === seat) {
          game.window = null;
          say(game, `📣 ${seat.name} calls UNO!`);
        }
      } else if (seat.hand.length > 2) {
        await interaction.reply(priv('🎴 You can only call UNO when you are about to have one card left.'));
        return true;
      }
      await interaction.update(handView(game, seat));
      return true;
    }
    if (act === 'refresh') {
      await interaction.update(handView(game, seat));
      return true;
    }
    // Everything below needs the player's turn.
    const index = game.seats.indexOf(seat);
    if (game.turn !== index) {
      await interaction.reply(priv(`🎴 It is ${game.seats[game.turn].name}'s turn.`));
      return true;
    }
    if (act === 'draw') {
      game.window = null;
      if (game.pending) {
        const victim = game.pending.victim;
        game.pending = null;
        drawCards(game, seat, 4);
        say(game, `➕ ${seat.name} takes four cards and is skipped.`);
        game.turn = nextIndex(game, victim, 1);
        await interaction.update(handView(game, seat));
        startTurn(game);
        return true;
      }
      if (game.drawn) {
        await interaction.reply(priv('🎴 You already drew. Play the card you drew, or pass.'));
        return true;
      }
      const card = drawCards(game, seat, 1)[0];
      if (!card) {
        say(game, `🎴 The deck is empty, so ${seat.name} passes.`);
        game.turn = nextIndex(game, index, 1);
        await interaction.update(handView(game, seat));
        startTurn(game);
        return true;
      }
      say(game, `${seat.name} draws a card.`);
      if (playable(game, card)) {
        game.drawn = card;
        schedule(game);
        await interaction.update(handView(game, seat));
      } else {
        game.turn = nextIndex(game, index, 1);
        await interaction.update({ ...handView(game, seat), content: `🎴 You drew ${cardText(card)}, which you cannot play.\n${handText(seat)}`, components: [] });
        startTurn(game);
      }
      return true;
    }
    if (act === 'pass') {
      if (!game.drawn) {
        await interaction.reply(priv('🎴 You can only pass after drawing a card.'));
        return true;
      }
      game.drawn = null;
      game.window = null;
      say(game, `${seat.name} passes.`);
      game.turn = nextIndex(game, index, 1);
      await interaction.update({ content: '🎴 You passed.', components: [] });
      startTurn(game);
      return true;
    }
    if (act === 'chal') {
      const pending = game.pending;
      if (!pending) {
        await interaction.reply(priv('🎴 There is nothing to challenge.'));
        return true;
      }
      game.pending = null;
      game.window = null;
      const from = game.seats[pending.from];
      if (pending.bluff) {
        say(game, `⚔️ ${seat.name} challenged and was right! ${from.name} had a card of the colour and draws four cards.`);
        drawCards(game, from, 4);
      } else {
        say(game, `⚔️ ${seat.name} challenged but was wrong! They draw six cards and are skipped.`);
        drawCards(game, seat, 6);
        game.turn = nextIndex(game, index, 1);
      }
      await interaction.update(handView(game, seat));
      startTurn(game);
      return true;
    }
    if (act === 'play' || act === 'color') {
      if (game.pending) {
        await interaction.reply(priv('🎴 Challenge the Wild Draw Four or draw four cards first.'));
        return true;
      }
      const cardId = Number(act === 'play' ? interaction.values[0] : extra);
      const card = seat.hand.find((held) => held.id === cardId);
      if (!card || !playable(game, card) || (game.drawn && game.drawn !== card)) {
        await interaction.update(handView(game, seat));
        return true;
      }
      if (card.C === 'wild' && act === 'play') {
        const picker = new StringSelectMenuBuilder()
          .setCustomId(`uno:color:${channelId}:${card.id}`)
          .setPlaceholder('Pick the colour')
          .addOptions(COLORS.map((color) => ({ label: cap(color), value: color, emoji: EMOJI[color] })));
        await interaction.update({ content: `🌈 ${cardText(card)}: which colour?`, components: [new ActionRowBuilder().addComponents(picker)] });
        return true;
      }
      const color = card.C === 'wild' ? interaction.values[0] : null;
      if (card.C === 'wild' && !COLORS.includes(color)) return true;
      await interaction.update({ content: `✅ You played ${cardText(card)}.`, components: [] });
      playCard(game, index, card, color, seat.called);
      return true;
    }
    return true;
  };
};
