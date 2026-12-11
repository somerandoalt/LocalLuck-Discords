'use strict';
// Taxes, the bank vault and the public fund (the script's !tax, !vault, !fund).
// State is tax.json, shared with the script (see shared.js for who runs it when);
// the rules and numbers are Config.Tax, exported in botdata.json.
//  - Bills are progressive on net worth (wallet, savings, shares, items, minus
//    debt), with a daily minimum wealth tax for millionaires.
//  - Only active players are billed (core/activity.js).
//  - A bill can be paid in parts, from savings, or by selling shares.
// Penalties for dodging a bill (a wanted level) need the script's crime system,
// so while it is offline an unpaid bill just stays due.

const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const shared = require('../core/shared');
const play = require('../core/play');
const activity = require('../core/activity');
const events = require('../core/events');

const DEFAULTS = {
  Enabled: true,
  Interval: 10800,
  Due: 1800,
  Brackets: [[0, 0.01], [10000, 0.02], [100000, 0.04], [500000, 0.05], [1000000, 0.01]],
  WealthTax: { Threshold: 1000000, Rate: 0.02, Period: 86400 },
  MaxShare: 0.5,
  MinWealth: 1000,
  MinBill: 50,
  MinActions: 3,
  Seed: 5000,
  JoinDelay: 600,
  JoinGrace: 300,
};
const FUND = {
  Reserve: 20000, DividendShare: 0.005, MinClaim: 100, MaxClaim: 5000, BrokeUnder: 1000, Relief: 1500,
  ClaimCooldown: 86400, RichFrom: 1000000, LuckCost: 50000, LuckLevel: 1, LuckMinutes: 15, LuckCooldown: 21600,
};

const floor = Math.floor;
const now = () => floor(Date.now() / 1000);
const count = (value) => (Number.isFinite(value) ? Math.max(0, floor(value)) : 0);
const num = (value) => floor(value).toLocaleString('en-US');

function cfg() {
  const loaded = game.get();
  const T = { ...DEFAULTS, ...((loaded && loaded.Tax) || {}) };
  T.Fund = { ...FUND, ...(T.Fund || {}) };
  return T;
}

function load(T) {
  const file = shared.readJson(shared.TAX);
  if (file && typeof file === 'object') {
    return { Version: 1, Vault: count(file.Vault), LuckAt: count(file.LuckAt), Players: file.Players && typeof file.Players === 'object' ? file.Players : {} };
  }
  return { Version: 1, Vault: T.Seed, LuckAt: 0, Players: {} };
}

const save = (state) => shared.writeJson(shared.TAX, state);

// The player's record, with what the bot has seen of their activity merged in.
function entryFor(T, state, key) {
  const entry = state.Players[key] || { Next: now() + T.Interval };
  state.Players[key] = entry;
  for (const field of ['Next', 'Bill', 'Due', 'Paid', 'Evaded', 'Active', 'Actions', 'Score', 'WealthAt', 'Since', 'Claimed']) entry[field] = count(entry[field]);
  const seen = activity.of(key);
  if (seen && seen.Last > entry.Active) {
    // Someone back after a break gets a moment before anything is due.
    if (entry.Actions >= T.MinActions && !activity.isActive(entry)) {
      entry.Next = Math.max(entry.Next, now() + T.JoinDelay);
      if (entry.Bill > 0) entry.Due = Math.max(entry.Due, now() + T.JoinGrace);
      entry.Score = 0;
    }
    entry.Active = seen.Last;
    entry.Actions = Math.max(entry.Actions, seen.Total);
    entry.Score = Math.max(entry.Score, seen.Score);
  }
  return entry;
}

// Stocks -------------------------------------------------------------------------

function market() {
  const loaded = game.get();
  const stocks = loaded && loaded.Stocks;
  const file = shared.readJson(shared.SETTINGS) || {};
  const saved = file.Stocks || {};
  const companies = Array.isArray(saved.Companies) ? saved.Companies : [];
  const price = (ticker) => {
    const live = saved.Prices && saved.Prices[ticker];
    if (live && Number(live.Price) > 0) return Number(live.Price);
    const listed = ((stocks && stocks.List) || []).find((stock) => stock.Ticker === ticker);
    return listed ? Number(listed.Base || listed.Price) || 0 : 0;
  };
  return { file, companies, price, fee: (stocks && stocks.FeeRate) || 0.01, open: saved.Enabled !== false };
}

const sharesValue = (data, M) => Object.entries(data.Stocks || {}).reduce((sum, [ticker, holding]) => sum + floor((holding.Shares || 0) * M.price(ticker) + 0.5), 0);

// Sells just enough shares to raise `need` coins (ordinary shares first, then
// player companies, limited by their treasury). Changes data and the market file.
function liquidate(data, need) {
  const M = market();
  if (!M.open || !data.Stocks) return 0;
  const companyOf = (ticker) => M.companies.find((company) => company.Ticker === ticker);
  const tickers = Object.keys(data.Stocks).sort((a, b) => Number(Boolean(companyOf(a))) - Number(Boolean(companyOf(b))) || a.localeCompare(b));
  let raised = 0;
  let companyChanged = false;
  for (const ticker of tickers) {
    if (raised >= need) break;
    const holding = data.Stocks[ticker];
    const price = M.price(ticker);
    if (price <= 0) continue;
    const company = companyOf(ticker);
    let shares = Math.min(holding.Shares, Math.ceil((need - raised + 1) / (price * (1 - M.fee))));
    if (company) shares = Math.min(shares, floor(company.Capital / price));
    if (shares < 1) continue;
    const value = floor(shares * price + 0.5);
    let proceeds = Math.max(0, value - Math.max(1, floor(value * M.fee + 0.5)));
    if (company) {
      proceeds = Math.min(proceeds, floor(company.Capital));
      company.Capital -= proceeds;
      company.Outstanding = Math.max(0, company.Outstanding - shares);
      companyChanged = true;
    }
    holding.Cost = Math.max(0, (holding.Cost || 0) * (1 - shares / holding.Shares));
    holding.Shares -= shares;
    if (holding.Shares <= 0) delete data.Stocks[ticker];
    raised += proceeds;
  }
  if (companyChanged) shared.writeJson(shared.SETTINGS, M.file);
  data.Balance += raised;
  return raised;
}

// Bills ------------------------------------------------------------------------------

function wealthOf(data) {
  const savings = (data.Bank && Number(data.Bank.Savings)) || 0;
  const debt = (data.Bank && Number(data.Bank.Debt)) || 0;
  const liquid = (data.Balance || 0) + savings + sharesValue(data, market());
  const items = (data.Items || []).reduce((sum, item) => sum + (Number(item.Value) || 0), 0);
  return { worth: Math.max(0, liquid + items - debt), liquid, savings };
}

const bracketTax = (T, worth) =>
  T.Brackets.reduce((sum, [from, rate], index) => {
    const to = T.Brackets[index + 1] ? T.Brackets[index + 1][0] : Infinity;
    return worth > from ? sum + (Math.min(worth, to) - from) * rate : sum;
  }, 0);

// Issues a bill into entry if one is owed. Returns { bill, extra }.
function issue(T, entry, data) {
  const time = now();
  const { worth, liquid } = wealthOf(data);
  let total = 0;
  let extra = 0;
  if (worth >= T.MinWealth) {
    // The mayor can raise or lower the rate.
    const bill = Math.max(floor(bracketTax(T, worth) * require('../core/mayor').taxMult()), T.MinBill);
    const W = T.WealthTax;
    if (worth >= W.Threshold) {
      if (entry.WealthAt === 0) {
        entry.WealthAt = time;
        entry.Since = 0;
      } else if (time - entry.WealthAt >= W.Period) {
        extra = Math.max(0, floor(worth * W.Rate) - entry.Since - bill);
        entry.WealthAt = time;
        entry.Since = 0;
      }
    } else entry.WealthAt = 0;
    total = Math.min(bill + extra, floor(liquid * T.MaxShare));
    extra = Math.max(0, total - bill);
  }
  if (total < T.MinBill) {
    entry.Next = time + T.Interval;
    return { bill: 0, extra: 0 };
  }
  entry.Bill = total;
  entry.Due = time + T.Due;
  return { bill: total, extra };
}

const due = (T, entry) => entry.Bill === 0 && now() >= entry.Next && activity.isActive(entry);

// Staff pay no tax while they are staff: anything open is dropped, and the clock
// starts fresh so nothing is owed for that time later.
function exempt(T, entry) {
  Object.assign(entry, { Bill: 0, Due: 0, WealthAt: 0, Since: 0, Next: now() + T.Interval });
}

// Called after a player's command while the script is offline: bills them if it
// is time. -> a private notice, or null.
function review(discordId) {
  if (!shared.standalone()) return null;
  const T = cfg();
  const roblox = store.robloxOf(discordId);
  if (!T.Enabled || !roblox) return null;
  const state = load(T);
  const entry = entryFor(T, state, String(roblox));
  let note = null;
  if (staff.isStaff(roblox)) exempt(T, entry);
  else if (due(T, entry)) {
    const result = issue(T, entry, store.view(discordId).data);
    if (result.bill > 0) {
      note = `🧾 Your tax bill is ${num(result.bill)} coins${result.extra ? ` (includes ${num(result.extra)} wealth tax)` : ''}, due in ${shared.duration(T.Due)}. Use \`/money tax action:pay\`.`;
    }
  }
  save(state);
  return note;
}

function parseAmount(text) {
  const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(String(text || '').trim().toLowerCase().replace(/,/g, ''));
  if (!match) return null;
  const value = floor(Number(match[1]) * (match[2] === 'k' ? 1000 : match[2] === 'm' ? 1000000 : 1));
  return value >= 1 ? value : null;
}

const staff = require('../core/staff');

module.exports = function register({ add, fail }) {
  // /tax ----------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('tax')
      .setDescription('Your tax bill, and pay it')
      .addStringOption((o) =>
        o.setName('action').setDescription('Leave empty to see your bill').addChoices(
          { name: 'pay my bill', value: 'pay' },
          { name: 'pay, selling shares if needed', value: 'stocks' },
        ),
      )
      .addStringOption((o) => o.setName('amount').setDescription('Pay only part of it, like 5000 or 20k')),
    async (interaction) => {
      const action = interaction.options.getString('action') || '';
      const part = interaction.options.getString('amount');
      if (!shared.standalone()) {
        const words = action === 'stocks' ? 'pay stocks' : part ? `pay ${part.replace(/\s+/g, '')}` : action;
        return play.respond(interaction, `tax ${words}`.trim(), false);
      }

      const T = cfg();
      if (!T.Enabled) return interaction.reply({ content: '🧾 Taxes are switched off.', flags: 64 });
      const roblox = store.robloxOf(interaction.user.id);
      if (!roblox) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');

      const state = load(T);
      const entry = entryFor(T, state, String(roblox));
      if (staff.isStaff(roblox)) {
        exempt(T, entry);
        save(state);
        return interaction.reply({ content: `🧾 You are staff, so you pay no tax. Vault: ${num(state.Vault)}`, flags: 64 });
      }
      if (due(T, entry)) issue(T, entry, store.view(interaction.user.id).data);

      if (action || part) {
        if (entry.Bill <= 0) {
          save(state);
          return interaction.reply({ content: "🧾 You don't owe any tax right now.", flags: 64 });
        }
        let want = entry.Bill;
        if (part) {
          const amount = parseAmount(part);
          if (amount === null) return fail(interaction, 'The amount is a number like 5000, 20k or 1.5m.');
          want = Math.min(amount, entry.Bill);
        }
        let sold = 0;
        const out = store.edit(interaction.user.id, (data) => {
          const savings = () => (data.Bank && Number(data.Bank.Savings)) || 0;
          if (action === 'stocks') {
            if (data.Balance + savings() < want) sold = liquidate(data, want - data.Balance - savings());
            want = Math.min(want, data.Balance + savings());
          }
          if (want < 1 || data.Balance + savings() < want) {
            return { error: `You need ${num(want)} coins (wallet and savings hold ${num(data.Balance + savings())}). Choose "selling shares", or pay part with the \`amount\` option.` };
          }
          // The wallet first, then savings.
          const fromWallet = Math.min(data.Balance, want);
          data.Balance -= fromWallet;
          if (want > fromWallet) {
            data.Bank.Savings -= want - fromWallet;
            data.Bank.Fresh = Math.min(data.Bank.Fresh || 0, data.Bank.Savings);
          }
          return {};
        });
        if (out.error) return fail(interaction, out.error);
        if (out.result.error) return fail(interaction, out.result.error);
        state.Vault += want;
        entry.Bill -= want;
        entry.Paid += want;
        entry.Since += want;
        if (entry.Bill <= 0) {
          entry.Bill = 0;
          entry.Due = 0;
          entry.Next = now() + T.Interval;
        }
        save(state);
        return interaction.reply(
          `🧾 ${interaction.user} paid ${num(want)} coins in taxes${sold ? ` (sold shares for ${num(sold)})` : ''}.${entry.Bill ? ` Still owed: ${num(entry.Bill)}.` : ''} The bank vault now holds ${num(state.Vault)} coins.`,
        );
      }

      save(state);
      const worth = wealthOf(store.view(interaction.user.id).data).worth;
      if (entry.Bill > 0) {
        return interaction.reply({ content: `🧾 You owe ${num(entry.Bill)} coins in tax, due in ${shared.duration(Math.max(0, entry.Due - now()))}. Use \`/money tax action:pay\`.\nNet worth: ${num(worth)} | Vault: ${num(state.Vault)}`, flags: 64 });
      }
      const when = activity.isActive(entry) ? `Next bill in about ${shared.duration(Math.max(0, entry.Next - now()))}.` : 'You are not being billed until you have played a bit more.';
      const wealth = worth >= T.WealthTax.Threshold ? `\nWealth tax: at least ${num(worth * T.WealthTax.Rate)} a day (${num(entry.Since)} paid so far today).` : '';
      return interaction.reply({
        content: `🧾 No tax due. ${when}\nNet worth: ${num(worth)} | A bill on that is about ${num(bracketTax(T, worth) * require('../core/mayor').taxMult())} (progressive, mayor included).${wealth}\nPaid so far: ${num(entry.Paid)} | Vault: ${num(state.Vault)}`,
        flags: 64,
      });
    },
  );

  // /fund --------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('fund')
      .setDescription('What tax money does for players: dividend, relief and luck boosts')
      .addStringOption((o) =>
        o.setName('action').setDescription('Leave empty to see the fund').addChoices(
          { name: 'claim my daily dividend or relief', value: 'claim' },
          { name: 'buy everyone a luck boost', value: 'luck' },
        ),
      ),
    async (interaction) => {
      const action = interaction.options.getString('action') || '';
      if (!shared.standalone()) return play.respond(interaction, `fund ${action}`.trim(), false);
      const T = cfg();
      const F = T.Fund;
      if (!T.Enabled) return interaction.reply({ content: '🧾 Taxes are switched off.', flags: 64 });
      const state = load(T);

      if (!action) {
        return interaction.reply(`🏛️ **Public fund** (vault ${num(state.Vault)})\n• \`claim\`: a daily dividend for active players under ${num(F.RichFrom)} net worth, or ${num(F.Relief)} relief under ${num(F.BrokeUnder)}\n• \`luck\`: spend ${num(F.LuckCost)} on a ${F.LuckMinutes} minute luck boost for everyone`);
      }
      const roblox = store.robloxOf(interaction.user.id);
      if (!roblox) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const entry = entryFor(T, state, String(roblox));

      if (action === 'luck') {
        const wait = state.LuckAt + F.LuckCooldown - now();
        if (wait > 0) return fail(interaction, `The fund can buy another luck boost in ${shared.duration(wait)}.`);
        if (state.Vault < F.LuckCost + F.Reserve) return fail(interaction, `The vault needs ${num(F.LuckCost + F.Reserve)} coins for that.`);
        if (!events.startLuck(F.LuckLevel, F.LuckMinutes)) return fail(interaction, "A luck boost can't start right now (one may already be running).");
        state.Vault -= F.LuckCost;
        state.LuckAt = now();
        save(state);
        return interaction.reply(`🏛️ ${interaction.user} spent ${num(F.LuckCost)} coins of tax money on a luck boost for everyone!`);
      }

      const wait = entry.Claimed + F.ClaimCooldown - now();
      if (wait > 0) return fail(interaction, `You can claim again in ${shared.duration(wait)}.`);
      let amount = 0;
      let broke = false;
      const out = store.edit(interaction.user.id, (data) => {
        const { worth } = wealthOf(data);
        if (entry.Actions < T.MinActions || worth >= F.RichFrom) return { error: "The fund is for active players who aren't millionaires." };
        broke = worth < F.BrokeUnder;
        amount = Math.min(Math.max(floor(state.Vault * F.DividendShare), F.MinClaim), F.MaxClaim);
        if (broke) amount = Math.max(amount, F.Relief);
        if (state.Vault < amount + (broke ? 0 : F.Reserve)) return { error: 'The vault is too low right now. It fills up as taxes are paid.' };
        data.Balance += amount;
        return {};
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      state.Vault -= amount;
      entry.Claimed = now();
      save(state);
      return interaction.reply(`🏛️ ${interaction.user} received ${num(amount)} coins from the public fund (${broke ? 'relief' : 'dividend'}).`);
    },
  );

  // /vault --------------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('vault').setDescription('What the bank vault holds'), async (interaction) => {
    if (!shared.standalone()) return play.respond(interaction, 'vault', false);
    const state = load(cfg());
    return interaction.reply(`🏦 The bank vault holds ${num(state.Vault)} coins from taxes. It pays for \`/money fund\`, and criminals can try to rob it in the Roblox script.`);
  });
};

module.exports.review = review;
