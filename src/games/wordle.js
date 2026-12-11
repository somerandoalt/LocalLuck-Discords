'use strict';
// Wordle (the script's !wordle and !guess). Same word list and scoring: six
// tries, greens first then yellows, keyboard tracking and hard mode. Games and
// stats are kept in memory per Discord user (like the script's, they are not
// saved) and every reply is private to the player.

const crypto = require('crypto');
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const words = require('./wordlist.json');

const ANSWERS = words.answers;
const VALID = new Set([...words.answers, ...words.extra]);
const SQUARE = ['⚫', '🟨', '🟩'];
const PRAISE = ['Genius', 'Magnificent', 'Impressive', 'Splendid', 'Great', 'Phew'];
const ORD = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
const MAX_GUESSES = 6;

const games = new Map();
const allStats = new Map();

function stats(id) {
  if (!allStats.has(id)) allStats.set(id, { played: 0, won: 0, streak: 0, best: 0, dist: [0, 0, 0, 0, 0, 0], seen: new Set() });
  return allStats.get(id);
}

// 3 = right place, 2 = in the word, 1 = not in the word (or already used).
function score(guess, answer) {
  const result = [1, 1, 1, 1, 1];
  const left = {};
  for (let i = 0; i < 5; i += 1) {
    if (guess[i] === answer[i]) result[i] = 3;
    else left[answer[i]] = (left[answer[i]] || 0) + 1;
  }
  for (let i = 0; i < 5; i += 1) {
    if (result[i] !== 3 && (left[guess[i]] || 0) > 0) {
      result[i] = 2;
      left[guess[i]] -= 1;
    }
  }
  return result;
}

function hardProblem(game, guess) {
  for (const row of game.rows) {
    const need = {};
    for (let i = 0; i < 5; i += 1) {
      const letter = row.word[i];
      if (row.result[i] === 3) {
        if (guess[i] !== letter) return `${ORD[i]} letter must be ${letter.toUpperCase()}`;
        need[letter] = (need[letter] || 0) + 1;
      } else if (row.result[i] === 2) need[letter] = (need[letter] || 0) + 1;
    }
    for (const [letter, count] of Object.entries(need)) {
      if (guess.split(letter).length - 1 < count) return `Guess must contain ${letter.toUpperCase()}`;
    }
  }
  return null;
}

const board = (game) => game.rows.map((row) => `${row.result.map((r) => SQUARE[r - 1]).join('')} ${row.word.toUpperCase()}`).join('\n');

function keyboard(game) {
  const groups = { 3: [], 2: [], 1: [], 0: [] };
  for (let code = 97; code <= 122; code += 1) {
    const letter = String.fromCharCode(code);
    groups[game.keys[letter] || 0].push(letter.toUpperCase());
  }
  const text = (list) => (list.length ? list.join(' ') : '-');
  return `⌨️ 🟩 ${text(groups[3])} | 🟨 ${text(groups[2])} | ⚫ ${text(groups[1])} | Unused: ${text(groups[0])}`;
}

function start(id) {
  const s = stats(id);
  let answer;
  for (let i = 0; i < 30; i += 1) {
    answer = ANSWERS[crypto.randomInt(0, ANSWERS.length)];
    if (!s.seen.has(answer)) break;
  }
  if (s.seen.has(answer)) s.seen.clear();
  s.seen.add(answer);
  games.set(id, { answer, rows: [], keys: {}, hard: false });
  return '🔤 **Wordle:** guess the five letter word in six tries. 🟩 right letter, right place | 🟨 in the word, wrong place | ⚫ not in the word.\nUse `/games guess word:crane`. Hard mode: `/games wordle action:hard` before your first guess. Give up: `/games wordle action:quit`.';
}

module.exports = function register({ add }) {
  const priv = (content) => ({ content, flags: MessageFlags.Ephemeral });

  add(
    new SlashCommandBuilder()
      .setName('wordle')
      .setDescription('Play Wordle: start a puzzle, see your board, hard mode, stats')
      .addStringOption((o) =>
        o.setName('action').setDescription('What to do (default: start or show your board)').addChoices(
          { name: 'Start / show board', value: 'start' },
          { name: 'Hard mode (before the first guess)', value: 'hard' },
          { name: 'Stats this session', value: 'stats' },
          { name: 'Give up', value: 'quit' },
        ),
      ),
    async (interaction) => {
      const id = interaction.user.id;
      const action = interaction.options.getString('action') || 'start';
      const game = games.get(id);
      const s = stats(id);
      if (action === 'stats') {
        const rate = s.played > 0 ? Math.round((s.won / s.played) * 100) : 0;
        return interaction.reply(priv(`📊 Wordle this session: played ${s.played}, won ${s.won} (${rate}%), streak ${s.streak}, best streak ${s.best}\nWins by guess: ${s.dist.map((n, i) => `${i + 1}: ${n}`).join(', ')}`));
      }
      if (action === 'quit') {
        if (!game) return interaction.reply(priv('🔤 You are not playing Wordle. Start with `/games wordle`.'));
        s.played += 1;
        s.streak = 0;
        games.delete(id);
        return interaction.reply(priv(`🔤 You gave up. The word was **${game.answer.toUpperCase()}**.`));
      }
      if (action === 'hard') {
        if (!game) return interaction.reply(priv('🔤 Start a puzzle first with `/games wordle`, then use hard mode.'));
        if (game.rows.length > 0) return interaction.reply(priv('🔤 Hard mode can only be switched before your first guess.'));
        game.hard = !game.hard;
        return interaction.reply(priv(game.hard ? '🔥 Hard mode on: every hint you uncover has to be used in your next guesses.' : '🔤 Hard mode off.'));
      }
      if (!game) return interaction.reply(priv(start(id)));
      if (game.rows.length === 0) return interaction.reply(priv('🔤 Your puzzle is ready. Make a guess with `/games guess`.'));
      return interaction.reply(priv(`🔤 Wordle (${game.rows.length} of six)\n${board(game)}\n${keyboard(game)}`));
    },
  );

  add(
    new SlashCommandBuilder()
      .setName('guess')
      .setDescription('Make a Wordle guess')
      .addStringOption((o) => o.setName('word').setDescription('A five letter word').setRequired(true).setMinLength(1).setMaxLength(20)),
    async (interaction) => {
      const id = interaction.user.id;
      const game = games.get(id);
      if (!game) return interaction.reply(priv('🔤 You are not playing Wordle. Start with `/games wordle`.'));
      const word = interaction.options.getString('word').trim().toLowerCase();
      if (!/^[a-z]+$/.test(word)) return interaction.reply(priv('Letters only'));
      if (word.length < 5) return interaction.reply(priv('Not enough letters'));
      if (word.length > 5) return interaction.reply(priv('Too many letters'));
      if (!VALID.has(word)) return interaction.reply(priv('Not in word list'));
      if (game.hard) {
        const problem = hardProblem(game, word);
        if (problem) return interaction.reply(priv(`🔥 ${problem}`));
      }
      const result = score(word, game.answer);
      game.rows.push({ word, result });
      for (let i = 0; i < 5; i += 1) if (result[i] > (game.keys[word[i]] || 0)) game.keys[word[i]] = result[i];
      const tries = game.rows.length;
      const header = `🔤 ${interaction.user.displayName}'s Wordle (${tries} of six)\n${board(game)}`;
      const s = stats(id);
      if (word === game.answer) {
        s.played += 1;
        s.won += 1;
        s.streak += 1;
        s.best = Math.max(s.best, s.streak);
        s.dist[tries - 1] += 1;
        games.delete(id);
        // The solved board is public (no letters spoil anything) so players can show off.
        const squares = game.rows.map((row) => row.result.map((r) => SQUARE[r - 1]).join('')).join('\n');
        return interaction.reply(`🎉 ${interaction.user} solved Wordle: **${PRAISE[tries - 1]}**, in ${tries} ${tries === 1 ? 'guess' : 'guesses'}!\n${squares}`);
      }
      if (tries >= MAX_GUESSES) {
        s.played += 1;
        s.streak = 0;
        games.delete(id);
        return interaction.reply(priv(`${header}\n😔 Out of guesses. The word was **${game.answer.toUpperCase()}**.`));
      }
      return interaction.reply(priv(`${header}\n${keyboard(game)}`));
    },
  );
};
