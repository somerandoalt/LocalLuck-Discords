'use strict';
// Tasks: quiz and maths questions that pay coins or a case item (the script's
// !task and !answer). Runs entirely in the bot. Like in the script, a task and
// your streak only last while the bot is running and are not saved. Answer with
// the Answer button (it opens a form), or with /answer.

const crypto = require('crypto');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const events = require('../core/events');

const DEFAULTS = {
  MathChance: 0.5,
  MaxAttempts: 2,
  HourlyLimit: 20,
  ItemChance: 0.2,
  ItemCases: ['recon', 'phoenix'],
  StreakStep: 0.1,
  StreakMax: 0.5,
  Difficulties: [
    { Key: 'easy', Weight: 50, Coins: [20, 35], Seconds: 30, Rarity: 'milspec' },
    { Key: 'medium', Weight: 35, Coins: [45, 75], Seconds: 40, Rarity: 'restricted' },
    { Key: 'hard', Weight: 15, Coins: [90, 140], Seconds: 50, Rarity: 'classified' },
  ],
};

// [difficulty, question, shown answer, ...other accepted answers]
const QUESTIONS = [
  ['easy', 'What color do you get by mixing red and blue?', 'purple', 'violet'],
  ['easy', 'How many days are in a week?', '7', 'seven'],
  ['easy', 'What is the capital of France?', 'paris'],
  ['easy', 'How many legs does a spider have?', '8', 'eight'],
  ['easy', 'What is the largest ocean on Earth?', 'pacific', 'pacific ocean'],
  ['easy', 'What animal says moo?', 'cow'],
  ['easy', 'How many minutes are in an hour?', '60', 'sixty'],
  ['easy', 'Which gas do plants take in from the air?', 'carbon dioxide', 'co2'],
  ['easy', 'What is frozen water called?', 'ice'],
  ['easy', 'How many sides does a triangle have?', '3', 'three'],
  ['easy', 'What is the opposite of hot?', 'cold'],
  ['easy', 'In this game, which command claims your daily coins?', 'daily'],
  ['medium', 'What is the capital of Japan?', 'tokyo'],
  ['medium', 'What is the capital of Australia?', 'canberra'],
  ['medium', 'Which planet is known as the Red Planet?', 'mars'],
  ['medium', 'How many continents are there?', '7', 'seven'],
  ['medium', 'What is H2O more commonly called?', 'water'],
  ['medium', 'Who painted the Mona Lisa?', 'leonardo da vinci', 'da vinci', 'leonardo'],
  ['medium', 'What is the largest planet in our solar system?', 'jupiter'],
  ['medium', 'How many players are on the field for one soccer team?', '11', 'eleven'],
  ['medium', 'What is the chemical symbol for gold?', 'au'],
  ['medium', 'In what year did World War II end?', '1945'],
  ['medium', 'What is the hardest natural substance?', 'diamond'],
  ['medium', 'What is the largest mammal?', 'blue whale', 'whale'],
  ['medium', 'How many strings does a standard guitar have?', '6', 'six'],
  ['medium', 'What is the smallest prime number?', '2', 'two'],
  ['medium', 'What language is mainly spoken in Brazil?', 'portuguese'],
  ['medium', 'What is the capital of Canada?', 'ottawa'],
  ['medium', 'How many sides does a hexagon have?', '6', 'six'],
  ['medium', 'What is the tallest mountain above sea level?', 'everest', 'mount everest'],
  ['medium', 'Which planet is famous for its rings?', 'saturn'],
  ['medium', 'Who wrote the Harry Potter books?', 'jk rowling', 'j k rowling', 'rowling'],
  ['medium', 'In this game, which command shows the jackpot pool?', 'jackpot'],
  ['hard', 'What is the chemical symbol for sodium?', 'na'],
  ['hard', 'What is the longest river in Africa?', 'nile', 'the nile', 'nile river'],
  ['hard', 'Who wrote Romeo and Juliet?', 'shakespeare', 'william shakespeare'],
  ['hard', 'What is the square root of 144?', '12', 'twelve'],
  ['hard', 'How many bones are in the adult human body?', '206'],
  ['hard', 'What is the capital of Brazil?', 'brasilia'],
  ['hard', 'Which element has the atomic number 1?', 'hydrogen'],
  ['hard', 'What is the capital of Turkey?', 'ankara'],
  ['hard', 'What is the largest hot desert in the world?', 'sahara', 'the sahara', 'sahara desert'],
  ['hard', 'In what year did the Titanic sink?', '1912'],
  ['hard', 'In chess, which piece can only move diagonally?', 'bishop'],
  ['hard', 'At what temperature in Fahrenheit does water freeze?', '32'],
  ['hard', 'What is the currency of Japan?', 'yen'],
  ['hard', 'How many hearts does an octopus have?', '3', 'three'],
  ['hard', 'What is the main ingredient in guacamole?', 'avocado', 'avocados'],
  ['hard', 'What is the chemical symbol for iron?', 'fe'],
  ['hard', 'Who developed the theory of general relativity?', 'einstein', 'albert einstein'],
  ['hard', 'What is the capital of New Zealand?', 'wellington'],
  ['hard', 'What is the smallest country in the world?', 'vatican city', 'vatican', 'the vatican'],
  ['hard', 'Which element has the chemical symbol Pb?', 'lead'],
];

const rand = (low, high) => crypto.randomInt(low, high + 1);

const MATH = {
  easy: [
    () => { const a = rand(10, 99); const b = rand(10, 99); return [`${a} + ${b}`, a + b]; },
    () => { const a = rand(20, 99); const b = rand(10, a); return [`${a} - ${b}`, a - b]; },
    () => { const a = rand(2, 9); const b = rand(2, 9); return [`${a} x ${b}`, a * b]; },
    () => { const x = rand(5, 60); const b = rand(5, 40); return [`x + ${b} = ${x + b}. What is x`, x]; },
  ],
  medium: [
    () => { const a = rand(11, 25); const b = rand(3, 9); return [`${a} x ${b}`, a * b]; },
    () => { const a = rand(10, 50); const b = rand(2, 9); const c = rand(2, 9); return [`${a} + ${b} x ${c}`, a + b * c]; },
    () => { const a = rand(6, 15); const b = rand(6, 15); const c = rand(10, 50); return [`${a} x ${b} - ${c}`, a * b - c]; },
    () => { const d = rand(3, 12); const q = rand(3, 15); return [`${d * q} / ${d}`, q]; },
    () => { const x = rand(2, 15); const a = rand(2, 9); const b = rand(1, 30); return [`${a}x + ${b} = ${a * x + b}. What is x`, x]; },
  ],
  hard: [
    () => { const a = rand(10, 40); const b = rand(10, 40); const c = rand(3, 9); return [`(${a} + ${b}) x ${c}`, (a + b) * c]; },
    () => { const a = rand(6, 15); const b = rand(6, 15); const c = rand(6, 15); const d = rand(6, 15); return [`${a} x ${b} + ${c} x ${d}`, a * b + c * d]; },
    () => { const n = rand(13, 30); return [`${n} squared`, n * n]; },
    () => { const a = rand(101, 499); const b = rand(6, 9); return [`${a} x ${b}`, a * b]; },
    () => { const x = rand(5, 30); const a = rand(3, 9); const b = rand(10, 80); return [`${a}x - ${b} = ${a * x - b}. What is x`, x]; },
  ],
};

// Lowercase, no punctuation, single spaces.
function canon(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s\-.]/g, '')
    .replace(/[-.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const active = new Map(); // discordId -> task
const stats = new Map(); // discordId -> { streak, issued, windowStart, recent }
const lastTask = new Map();

module.exports = function register({ add, num, fail, itemLabel }) {
  const settings = () => {
    const loaded = game.get();
    return { ...DEFAULTS, ...((loaded && loaded.Tasks) || {}) };
  };

  function statsFor(discordId) {
    let entry = stats.get(discordId);
    if (!entry) {
      entry = { streak: 0, issued: 0, windowStart: Date.now(), recent: [] };
      stats.set(discordId, entry);
    }
    if (Date.now() - entry.windowStart >= 3600000) {
      entry.issued = 0;
      entry.windowStart = Date.now();
    }
    return entry;
  }

  const streakBonus = (T, streak) => Math.min(T.StreakMax, Math.max(0, streak) * T.StreakStep);

  function pickDifficulty(T) {
    const total = T.Difficulties.reduce((sum, d) => sum + d.Weight, 0);
    let roll = (crypto.randomInt(0, 2 ** 40) / 2 ** 40) * total;
    for (const d of T.Difficulties) {
      roll -= d.Weight;
      if (roll < 0) return d;
    }
    return T.Difficulties[T.Difficulties.length - 1];
  }

  function newQuiz(difficulty, entry) {
    let pool = [];
    QUESTIONS.forEach((q, index) => {
      if (q[0] === difficulty.Key && !entry.recent.includes(index)) pool.push(index);
    });
    if (pool.length === 0) {
      entry.recent = [];
      QUESTIONS.forEach((q, index) => {
        if (q[0] === difficulty.Key) pool.push(index);
      });
    }
    if (pool.length === 0) return null;
    const index = pool[crypto.randomInt(0, pool.length)];
    const q = QUESTIONS[index];
    entry.recent.push(index);
    while (entry.recent.length > 15) entry.recent.shift();
    return { kind: 'quiz', question: `❓ ${q[1]}`, answers: q.slice(2).map(canon), shown: q[2], hint: 'a word or short answer' };
  }

  function newMath(difficulty) {
    const makers = MATH[difficulty.Key];
    const [text, answer] = makers[crypto.randomInt(0, makers.length)]();
    return { kind: 'math', question: `🧮 Solve: ${text}`, number: answer, shown: String(answer), hint: 'a number' };
  }

  // The reward is decided now so it can be shown with the question.
  function newReward(T, loaded, difficulty) {
    const cases = T.ItemCases.filter((key) => loaded && loaded.Cases[key] && (loaded.Cases[key].Items[difficulty.Rarity] || []).length > 0);
    if (cases.length > 0 && crypto.randomInt(0, 2 ** 40) / 2 ** 40 < T.ItemChance) {
      return { type: 'item', rarity: difficulty.Rarity, caseKey: cases[crypto.randomInt(0, cases.length)] };
    }
    return { type: 'coins', amount: rand(difficulty.Coins[0], difficulty.Coins[1]) };
  }

  function rewardText(loaded, reward) {
    if (reward.type === 'item') {
      const rarity = loaded && loaded.Rarities.find((r) => r.Key === reward.rarity);
      return `a ${rarity ? `${rarity.Emoji} ${rarity.Name}` : reward.rarity} item`;
    }
    return `${num(reward.amount)} coins`;
  }

  function buttons(discordId) {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`task:${discordId}:answer`).setLabel('Answer').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`task:${discordId}:skip`).setLabel('Skip').setStyle(ButtonStyle.Secondary),
      ),
    ];
  }

  function showTask(discordId, name, task) {
    const loaded = game.get();
    return {
      content: `🧩 ${name}'s task (${task.difficulty}) | ${task.question} | Reward: ${rewardText(loaded, task.reward)} | Answer in ${Math.max(1, Math.ceil((task.expires - Date.now()) / 1000))}s (${task.hint})`,
      components: buttons(discordId),
    };
  }

  function give(discordId, name) {
    const T = settings();
    const loaded = game.get();
    const entry = statsFor(discordId);
    if (entry.issued >= T.HourlyLimit) {
      const left = Math.ceil((3600000 - (Date.now() - entry.windowStart)) / 60000);
      return { content: `🧩 You've done ${T.HourlyLimit} tasks this hour. More in ${left}m.`, components: [] };
    }
    if (Date.now() - (lastTask.get(discordId) || 0) < 3000) return { content: '❌ Please wait a few seconds.', components: [] };

    const difficulty = pickDifficulty(T);
    let task = null;
    if (crypto.randomInt(0, 2 ** 40) / 2 ** 40 >= T.MathChance) task = newQuiz(difficulty, entry);
    task = task || newMath(difficulty);
    lastTask.set(discordId, Date.now());
    entry.issued += 1;
    task.difficulty = difficulty.Key;
    task.reward = newReward(T, loaded, difficulty);
    task.attempts = T.MaxAttempts;
    task.expires = Date.now() + difficulty.Seconds * 1000;
    active.set(discordId, task);
    return showTask(discordId, name, task);
  }

  function matches(task, text) {
    if (task.kind === 'math') {
      const cleaned = String(text).toLowerCase().replace(/[,\s]/g, '').replace(/^x=/, '');
      if (cleaned === '') return false;
      const number = Number(cleaned);
      return Number.isFinite(number) && Math.abs(number - task.number) < 0.000001;
    }
    const answer = canon(text);
    return answer !== '' && task.answers.includes(answer);
  }

  // Pays the reward for a correct answer. Returns the message.
  function payOut(discordId, task, entry, name) {
    const T = settings();
    const loaded = game.get();
    entry.streak += 1;
    const bonus = streakBonus(T, entry.streak - 1);
    const streakText = entry.streak > 1 ? ` (streak ${entry.streak}${bonus > 0 ? `, +${Math.round(bonus * 100)}%` : ''})` : '';
    let reward = task.reward;

    if (reward.type === 'item' && loaded) {
      const item = game.rollCaseItem(loaded, loaded.Cases[reward.caseKey], { Rarity: reward.rarity });
      const out = store.edit(discordId, (data) => store.addItems(data, [item], loaded.MaxInventory));
      if (!out.error) {
        return `✅ ${name} got it! 🎁 You earned ${item.Emoji} ${item.RarityName}: ${itemLabel(item)} (${item.CaseName})${out.result.autoSold ? ' (inventory full, sold for coins)' : ''}${streakText}`;
      }
      reward = { type: 'coins', amount: T.Difficulties[0].Coins[1] };
    }

    const coins = events.weekendBoost(Math.floor(reward.amount * (1 + bonus) + 0.5), 'Tasks');
    const out = store.edit(discordId, (data) => {
      data.Balance += coins;
    });
    if (out.error) return `❌ ${out.error}`;
    return `✅ ${name} got it! You earned ${num(coins)} coins${streakText} | Balance: ${num(out.data.Balance)}`;
  }

  // Handles an answer. Returns a message payload.
  function answer(discordId, name, text) {
    const task = active.get(discordId);
    const entry = statsFor(discordId);
    if (!task) return { content: "🧩 You don't have a task right now. Get one with `/games task`.", components: [] };
    if (Date.now() > task.expires) {
      active.delete(discordId);
      entry.streak = 0;
      return { content: `⌛ ${name}, time's up! The answer was ${task.shown}. Your streak is reset.`, components: [] };
    }
    if (!String(text).trim()) return { content: '🧩 Type your answer.', components: buttons(discordId) };
    if (matches(task, text)) {
      active.delete(discordId);
      return { content: payOut(discordId, task, entry, name), components: [] };
    }
    task.attempts -= 1;
    if (task.attempts > 0) return { content: `❌ ${name}, not quite. ${task.attempts} ${task.attempts === 1 ? 'try' : 'tries'} left.`, components: buttons(discordId) };
    active.delete(discordId);
    entry.streak = 0;
    return { content: `❌ ${name}, wrong again. The answer was ${task.shown}. Your streak is reset.`, components: [] };
  }

  const nameOf = (interaction) => (interaction.member && interaction.member.displayName) || interaction.user.username;

  // /task ----------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('task')
      .setDescription('Get a quiz or maths task for coins or a case item')
      .addStringOption((o) => o.setName('action').setDescription('Leave empty to get a task').addChoices({ name: 'my streak and tasks left', value: 'stats' }, { name: 'skip my task', value: 'skip' })),
    async (interaction) => {
      const discordId = interaction.user.id;
      if (!store.robloxOf(discordId)) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const action = interaction.options.getString('action');
      const name = nameOf(interaction);
      const T = settings();
      const entry = statsFor(discordId);

      if (action === 'stats') {
        return interaction.reply({ content: `🧩 ${name} | Streak: ${entry.streak} (next answer +${Math.round(streakBonus(T, entry.streak) * 100)}%) | Tasks left this hour: ${Math.max(0, T.HourlyLimit - entry.issued)}`, flags: MessageFlags.Ephemeral });
      }
      if (action === 'skip') {
        if (!active.has(discordId)) return interaction.reply({ content: "🧩 You don't have a task right now.", flags: MessageFlags.Ephemeral });
        active.delete(discordId);
        entry.streak = 0;
        return interaction.reply(`🧩 ${name} skipped their task. Streak reset.`);
      }

      const task = active.get(discordId);
      if (task) {
        if (Date.now() <= task.expires) return interaction.reply(showTask(discordId, name, task));
        active.delete(discordId);
        entry.streak = 0;
      }
      return interaction.reply(give(discordId, name));
    },
  );

  // /answer ---------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('answer')
      .setDescription('Answer your task')
      .addStringOption((o) => o.setName('reply').setDescription('Your answer').setRequired(true)),
    async (interaction) => interaction.reply(answer(interaction.user.id, nameOf(interaction), interaction.options.getString('reply'))),
  );

  // Buttons and the answer form --------------------------------------------------------
  module.exports.onComponent = async (interaction) => {
    const [kind, owner, action] = interaction.customId.split(':');
    if (kind !== 'task' && kind !== 'taskmodal') return false;
    if (interaction.user.id !== owner) {
      await interaction.reply({ content: '❌ This is not your task.', flags: MessageFlags.Ephemeral });
      return true;
    }
    const name = nameOf(interaction);

    if (kind === 'taskmodal') {
      await interaction.reply(answer(owner, name, interaction.fields.getTextInputValue('reply')));
      return true;
    }
    if (action === 'skip') {
      const entry = statsFor(owner);
      active.delete(owner);
      entry.streak = 0;
      await interaction.update({ content: `🧩 ${name} skipped their task. Streak reset.`, components: [] });
      return true;
    }
    const task = active.get(owner);
    if (!task || Date.now() > task.expires) {
      await interaction.reply(answer(owner, name, 'x'));
      return true;
    }
    const modal = new ModalBuilder().setCustomId(`taskmodal:${owner}:answer`).setTitle('Your answer');
    modal.addComponents(
      new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reply').setLabel(task.hint).setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80)),
    );
    await interaction.showModal(modal);
    return true;
  };
};
