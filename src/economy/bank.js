'use strict';
// Savings, loans and debt (the script's !bank, !deposit, !withdraw, !loan, !repay).
// Rates and limits come from the script's export (botdata.json), so they match it.
// Interest: when the player is not in the Roblox server the bot brings the account
// up to date first, like the script does when data loads. While they are in the
// server the script does the interest itself, and the bot only sends it its edits.

const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');

module.exports = function register({ add, num, onCooldown, fail }) {
  const floor = Math.floor;
  const ceil = Math.ceil;

  function parseAmount(text, max) {
    const t = String(text || '').trim().toLowerCase();
    if (t === 'all' || t === 'max') return max;
    if (t === 'half') return floor(max / 2);
    const match = t.match(/^(\d+\.?\d*)([km]?)$/);
    if (!match) return null;
    let value = parseFloat(match[1]);
    if (match[2] === 'k') value *= 1000;
    if (match[2] === 'm') value *= 1000000;
    return floor(value);
  }

  const period = (cfg) => floor(Date.now() / 1000 / cfg.PeriodSeconds);
  const creditLimit = (cfg, account) => cfg.BaseCreditLimit + floor(account.Savings * cfg.CreditPerSavings);

  function capDebt(cfg, account) {
    const limit = floor(creditLimit(cfg, account) * cfg.MaxDebtFactor);
    if (account.Debt > limit) account.Debt = limit;
  }

  function accrue(cfg, account) {
    const now = period(cfg);
    const periods = now - account.Tick;
    if (periods < 0 || !cfg.Enabled) {
      account.Tick = now;
      capDebt(cfg, account);
      return;
    }
    if (periods === 0) {
      capDebt(cfg, account);
      return;
    }
    account.Tick = now;
    for (let step = 1; step <= Math.min(periods, cfg.MaxCatchUp); step += 1) {
      if (account.Savings > 0) {
        let base = account.Savings;
        if (step === 1) base -= account.Fresh;
        base = Math.min(Math.max(base, 0), cfg.InterestCap);
        const gain = floor(base * cfg.SavingsRate);
        account.Savings += gain;
        account.Earned += gain;
      }
      if (account.Debt > 0) {
        const cost = ceil(account.Debt * cfg.LoanRate);
        account.Debt += cost;
        account.Charged += cost;
        capDebt(cfg, account);
      }
    }
    account.Fresh = 0;
  }

  // The player's account on `data`, created if needed, with interest up to date.
  function account(cfg, data, inGame) {
    if (!data.Bank) data.Bank = { Savings: 0, Debt: 0, Fresh: 0, Tick: period(cfg), Earned: 0, Charged: 0 };
    const acc = data.Bank;
    for (const key of ['Savings', 'Debt', 'Fresh', 'Earned', 'Charged']) acc[key] = Number(acc[key]) || 0;
    if (!Number.isFinite(acc.Tick)) acc.Tick = period(cfg);
    if (!inGame) accrue(cfg, acc);
    return acc;
  }

  const maxLoanFor = (cfg, acc) => {
    const available = creditLimit(cfg, acc) - acc.Debt;
    return available <= 0 ? 0 : floor(available / (1 + cfg.LoanFee));
  };

  const percent = (rate) => `${floor(rate * 10000 + 0.5) / 100}%`;

  function config(interaction) {
    const loaded = game.get();
    if (!loaded || !loaded.Bank) {
      fail(interaction, 'The bank data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
      return null;
    }
    if (!loaded.Bank.Enabled) {
      fail(interaction, '🔴 The bank is closed right now.');
      return null;
    }
    return loaded.Bank;
  }

  // /bank ------------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('bank').setDescription('Your wallet, savings, debt and the bank rates'), async (interaction) => {
    const cfg = config(interaction);
    if (!cfg) return null;
    const out = store.edit(interaction.user.id, (data) => {
      const acc = account(cfg, data, store.isLocked(store.robloxOf(interaction.user.id)));
      const maxLoan = maxLoanFor(cfg, acc);
      return { acc: { ...acc }, maxLoan, limit: creditLimit(cfg, acc) };
    });
    if (out.error) return fail(interaction, out.error);
    const { acc, maxLoan, limit } = out.result;
    const hours = cfg.PeriodSeconds === 3600 ? 'hour' : `${cfg.PeriodSeconds}s`;
    let advice;
    if (maxLoan >= cfg.MinLoan) advice = `💳 You can borrow up to ${num(maxLoan)} coins (credit limit ${num(limit)}). \`/money loan\`, \`/money deposit\`, \`/money withdraw\`.`;
    else if (acc.Debt > 0) advice = `⚠️ You owe ${num(acc.Debt)} and your credit limit is ${num(limit)}, so no new loans. \`/money repay\` to pay it down.`;
    else advice = '💳 No loans are available right now. `/money deposit` coins to raise your credit limit.';
    return interaction.reply(
      `🏦 **Bank** | 💰 Wallet: ${num(out.data.Balance)} | 🏧 Savings: ${num(acc.Savings)} | 💳 Debt: ${num(acc.Debt)}\n` +
        `📈 Savings earn ${percent(cfg.SavingsRate)} per ${hours} (on up to ${num(cfg.InterestCap)}). Loans cost ${percent(cfg.LoanRate)} per ${hours} plus a ${percent(cfg.LoanFee)} fee.\n${advice}`,
    );
  });

  // The four money commands share their setup.
  function action(name, description, amountText, run) {
    add(
      new SlashCommandBuilder()
        .setName(name)
        .setDescription(description)
        .addStringOption((o) => o.setName('amount').setDescription(amountText).setRequired(true)),
      async (interaction) => {
        const cfg = config(interaction);
        if (!cfg) return null;
        const wait = onCooldown(interaction.user.id, 'bank');
        if (wait) return fail(interaction, `Please wait ${wait}s.`);
        const text = interaction.options.getString('amount');
        const out = store.edit(interaction.user.id, (data) => {
          const acc = account(cfg, data, store.isLocked(store.robloxOf(interaction.user.id)));
          return run(cfg, data, acc, text);
        });
        if (out.error) return fail(interaction, out.error);
        if (out.result.error) return fail(interaction, out.result.error);
        return interaction.reply(out.result.text);
      },
    );
  }

  action('deposit', 'Move coins from your wallet into savings', '100, 1k, half, all', (cfg, data, acc, text) => {
    const amount = parseAmount(text, data.Balance);
    if (amount === null || amount < 1) return { error: data.Balance < 1 ? 'You have no coins in your wallet to deposit.' : 'Use a number like `100`, `1k`, `half` or `all`.' };
    if (amount > data.Balance) return { error: `You only have ${num(data.Balance)} coins in your wallet.` };
    data.Balance -= amount;
    acc.Savings += amount;
    acc.Fresh += amount;
    return { text: `🏧 Deposited ${num(amount)} coins. Savings: ${num(acc.Savings)} | Wallet: ${num(data.Balance)}` };
  });

  action('withdraw', 'Take coins out of savings', '100, 1k, half, all', (cfg, data, acc, text) => {
    const amount = parseAmount(text, acc.Savings);
    if (amount === null || amount < 1) return { error: acc.Savings < 1 ? 'You have no savings to withdraw.' : 'Use a number like `100`, `1k`, `half` or `all`.' };
    if (amount > acc.Savings) return { error: `You only have ${num(acc.Savings)} coins in savings.` };
    acc.Savings -= amount;
    acc.Fresh = Math.max(0, acc.Fresh - amount);
    data.Balance += amount;
    return { text: `🏧 Withdrew ${num(amount)} coins. Savings: ${num(acc.Savings)} | Wallet: ${num(data.Balance)}` };
  });

  action('loan', 'Borrow coins (you owe the amount plus a small fee)', '100, 1k, half, max', (cfg, data, acc, text) => {
    const maxLoan = maxLoanFor(cfg, acc);
    if (maxLoan < cfg.MinLoan) return { error: `No loan available. Your credit limit is ${num(creditLimit(cfg, acc))} and you owe ${num(acc.Debt)}.` };
    const amount = parseAmount(text, maxLoan);
    if (amount === null) return { error: 'Use a number like `100`, `1k`, `half` or `max`.' };
    if (amount < cfg.MinLoan) return { error: `The minimum loan is ${num(cfg.MinLoan)} coins.` };
    if (amount > maxLoan) return { error: `You can borrow at most ${num(maxLoan)} coins right now.` };
    const fee = ceil(amount * cfg.LoanFee);
    acc.Debt += amount + fee;
    acc.Charged += fee;
    data.Balance += amount;
    return { text: `💳 Borrowed ${num(amount)} coins (fee ${num(fee)}). Debt: ${num(acc.Debt)} | Wallet: ${num(data.Balance)}. Loans cost ${percent(cfg.LoanRate)} per period, so repay soon.` };
  });

  action('repay', 'Pay debt from your wallet', '100, 1k, half, all', (cfg, data, acc, text) => {
    if (acc.Debt <= 0) return { error: "You don't owe the bank anything." };
    const amount = Math.min(parseAmount(text, Math.min(data.Balance, acc.Debt)) ?? 0, acc.Debt);
    if (amount < 1) return { error: data.Balance < 1 ? 'Your wallet is empty. Use `/money withdraw` first.' : 'Use a number like `100`, `1k`, `half` or `all`.' };
    if (amount > data.Balance) return { error: `You only have ${num(data.Balance)} coins in your wallet. Use \`/money withdraw\` first.` };
    data.Balance -= amount;
    acc.Debt -= amount;
    return { text: acc.Debt === 0 ? `✅ Paid off your debt (${num(amount)} coins). Wallet: ${num(data.Balance)}` : `💳 Repaid ${num(amount)} coins. Still owed: ${num(acc.Debt)} | Wallet: ${num(data.Balance)}` };
  });
};
