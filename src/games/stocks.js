'use strict';
// The stock market (the script's !stocks, !stock, !buy, !sellstock, !portfolio,
// !market, !news). The market is shared state saved in settings.json (`Stocks`),
// so it follows the same rule as the lottery: while the script is online it owns
// the market and the bot hands the command over; while it is offline the bot runs
// the market itself with the same price model, and the script picks the prices up
// when it next starts. Company list and settings come from botdata.json (Stocks).
//
// The bot does not keep a timer. Missed ticks are played forward when someone
// uses a stock command (at most CatchUpTicks, like the script does on start).
// Holdings are saved in the player's file as `Stocks` = {TICKER: {Shares, Cost, Div}}.
// Not in the bot: creating and managing player companies (!company) and dividend
// payouts (the script only pays players who are in the server).

const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const shared = require('../core/shared');
const play = require('../core/play');

const MAX_SHARES = 1000000;
const RECENT = 12;
const MOODS = ['bull', 'flat', 'bear'];

const GOOD = ['beats earnings expectations', 'announces a huge buyback', 'wins a giant contract', 'gets an analyst upgrade', 'launches a hit product'];
const BAD = ['misses earnings expectations', 'faces a regulator probe', 'recalls a product', 'gets an analyst downgrade', 'loses a major customer'];
const SECTOR_GOOD = ['%s stocks rally on strong demand', 'Investors pile into %s stocks'];
const SECTOR_BAD = ['%s stocks slide on weak demand', 'Investors dump %s stocks'];
const MARKET_GOOD = ['Markets jump on rate cut hopes', 'A strong report lifts the whole market'];
const MARKET_BAD = ['Markets sink on rate fears', 'A weak report drags the whole market down'];

module.exports = function register({ add, num, fail }) {
  const floor = Math.floor;
  const lastUse = new Map();
  const pick = (list) => list[floor(Math.random() * list.length)];
  const roundPrice = (price) => Math.max(0.5, floor(price * 100 + 0.5) / 100);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

  function cooldown(userId, seconds) {
    const roblox = store.robloxOf(userId);
    if (roblox && host.bypassOf(roblox).Cooldowns) return 0;
    const wait = seconds * 1000 - (Date.now() - (lastUse.get(userId) || 0));
    if (wait > 0) return Math.ceil(wait / 1000);
    lastUse.set(userId, Date.now());
    return 0;
  }

  // Market state ---------------------------------------------------------------

  // Loads the market from settings.json, plays missed ticks forward and returns
  // { cfg, saved, list, byTicker, sectors, save }. null if there is no export.
  function open() {
    const loaded = game.get();
    const cfg = loaded && loaded.Stocks;
    if (!cfg || !Array.isArray(cfg.List)) return null;
    const file = shared.readJson(shared.SETTINGS) || {};
    const saved = file.Stocks && typeof file.Stocks === 'object' ? file.Stocks : { Version: 1 };
    saved.Prices = saved.Prices && typeof saved.Prices === 'object' ? saved.Prices : {};
    saved.News = Array.isArray(saved.News) ? saved.News : [];
    saved.Companies = Array.isArray(saved.Companies) ? saved.Companies : [];
    saved.Mood = MOODS.includes(saved.Mood) ? saved.Mood : 'flat';
    saved.Ticks = Number(saved.Ticks) || 0;
    saved.DividendTicks = Number(saved.DividendTicks) || 0;

    const list = cfg.List.map((entry) => ({ ...entry, Base: entry.Base || entry.Price }));
    const companies = cfg.Companies || { StartPrice: 10, Vol: 0.006, Beta: 1 };
    for (const company of saved.Companies) {
      if (!company || typeof company.Ticker !== 'string' || list.some((stock) => stock.Ticker === company.Ticker)) continue;
      list.push({
        Ticker: company.Ticker,
        Name: company.Name,
        Sector: 'Player',
        Vol: companies.Vol,
        Beta: companies.Beta,
        Div: company.Div || 0,
        Player: true,
        company,
        Base: company.Outstanding > 0 ? Math.max(0.5, company.Capital / company.Outstanding) : companies.StartPrice,
        Price: companies.StartPrice,
      });
    }
    for (const stock of list) {
      const was = saved.Prices[stock.Ticker];
      const price = was && Number(was.Price) > 0 ? roundPrice(Number(was.Price)) : stock.Player ? stock.Price : stock.Base;
      stock.Price = price;
      stock.Open = was && Number(was.Open) > 0 ? Number(was.Open) : price;
      stock.Recent = was && Array.isArray(was.Recent) && was.Recent.length > 0 ? was.Recent.slice(-RECENT) : [price];
      stock.History = was && Array.isArray(was.History) ? was.History.slice(-(cfg.HistoryHours || 48)) : [];
    }
    const byTicker = new Map(list.map((stock) => [stock.Ticker, stock]));
    const sectors = [...new Set(list.map((stock) => stock.Sector))];
    const market = { cfg, saved, list, byTicker, sectors };

    market.save = () => {
      for (const stock of list) {
        saved.Prices[stock.Ticker] = { Price: stock.Price, Open: stock.Open, Recent: stock.Recent, History: stock.History };
      }
      const fresh = shared.readJson(shared.SETTINGS) || {};
      fresh.Stocks = saved;
      shared.writeJson(shared.SETTINGS, fresh);
    };

    // Play forward the ticks that were missed since the last one.
    const now = floor(Date.now() / 1000);
    if (saved.LastTick) {
      const missed = clamp(floor((now - saved.LastTick) / cfg.TickSeconds), 0, cfg.CatchUpTicks || 1440);
      for (let i = 0; i < missed; i += 1) tick(market);
      if (missed > 0) {
        saved.LastTick += missed * cfg.TickSeconds;
        if (now - saved.LastTick > cfg.TickSeconds) saved.LastTick = now; // more than the cap was missed
        market.save();
      }
    } else {
      saved.LastTick = now;
      market.save();
    }
    return market;
  }

  function news(market, text) {
    market.saved.News.unshift({ Text: text, Time: floor(Date.now() / 1000) });
    market.saved.News.length = Math.min(market.saved.News.length, 10);
  }

  function fireNews(market) {
    const roll = Math.random();
    const up = Math.random() < 0.5;
    const jump = (stock, fraction) => {
      stock.Price = roundPrice(stock.Price * (1 + fraction));
    };
    if (roll < 0.65) {
      const stock = pick(market.list);
      const size = 0.03 + Math.random() * 0.06;
      jump(stock, up ? size : -size);
      news(market, `📰 ${stock.Name} (${stock.Ticker}) ${pick(up ? GOOD : BAD)} ${up ? '▲' : '▼'}${(size * 100).toFixed(1)}%`);
    } else if (roll < 0.9) {
      const sector = pick(market.sectors);
      const size = 0.015 + Math.random() * 0.025;
      for (const stock of market.list) if (stock.Sector === sector) jump(stock, (up ? size : -size) * stock.Beta);
      news(market, `📰 ${pick(up ? SECTOR_GOOD : SECTOR_BAD).replace('%s', sector)}`);
    } else {
      const size = 0.01 + Math.random() * 0.02;
      for (const stock of market.list) jump(stock, (up ? size : -size) * stock.Beta);
      news(market, `📰 ${pick(up ? MARKET_GOOD : MARKET_BAD)}`);
    }
  }

  // One step of the market, the same model as the script's stocks.Tick.
  function tick(market) {
    const { cfg, saved, list } = market;
    saved.Ticks += 1;
    const date = new Date();
    const day = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
    if (day !== saved.Day) {
      for (const stock of list) stock.Open = stock.Price;
      saved.Day = day;
    }
    if (Math.random() < cfg.MoodChange) saved.Mood = pick(MOODS);
    const marketMove = ((cfg.MoodDrift || {})[saved.Mood] || 0) + cfg.MarketVol * gauss();
    const sectorMove = {};
    for (const sector of market.sectors) sectorMove[sector] = cfg.SectorVol * gauss();
    for (const stock of list) {
      const pull = cfg.Reversion * Math.log(stock.Base / stock.Price);
      const move = clamp(stock.Beta * marketMove + sectorMove[stock.Sector] + stock.Vol * gauss() + pull, -cfg.MaxTickMove, cfg.MaxTickMove);
      stock.Price = roundPrice(stock.Price * Math.exp(move));
    }
    if (Math.random() < cfg.NewsChance) fireNews(market);
    const perHour = Math.max(1, floor(3600 / cfg.TickSeconds + 0.5));
    for (const stock of list) {
      stock.Recent.push(stock.Price);
      while (stock.Recent.length > RECENT) stock.Recent.shift();
      if (saved.Ticks % perHour === 0) {
        stock.History.push(stock.Price);
        while (stock.History.length > (cfg.HistoryHours || 48)) stock.History.shift();
      }
    }
    // Dividends are only paid by the script (to players in the server).
    saved.DividendTicks += 1;
    if (saved.DividendTicks >= cfg.DividendEvery) saved.DividendTicks = 0;
  }

  // Helpers --------------------------------------------------------------------

  const todayPct = (stock) => (stock.Open > 0 ? ((stock.Price - stock.Open) / stock.Open) * 100 : 0);
  const pctText = (pct) => `${pct > 0.005 ? '▲' : pct < -0.005 ? '▼' : '▬'}${Math.abs(pct).toFixed(2)}%`;
  const priceText = (price) => price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = (value) => `${value >= 0 ? '+' : '-'}${num(Math.abs(value))}`;
  const indexValue = (market, useOpen) => (market.list.reduce((sum, stock) => sum + (useOpen ? stock.Open : stock.Price) / stock.Base, 0) / market.list.length) * 1000;

  function sparkline(values) {
    const bars = '▁▂▃▄▅▆▇█';
    const low = Math.min(...values);
    const high = Math.max(...values);
    if (high <= low) return bars[3].repeat(values.length);
    return values.map((value) => bars[Math.min(7, floor(((value - low) / (high - low)) * 8))]).join('');
  }

  function findStock(market, query) {
    const text = String(query || '').trim().toLowerCase();
    if (!text) return null;
    const exact = market.byTicker.get(text.toUpperCase());
    if (exact) return exact;
    const matches = market.list.filter((stock) => stock.Ticker.toLowerCase().startsWith(text) || stock.Name.toLowerCase().startsWith(text));
    return matches.length === 1 ? matches[0] : null;
  }

  const gross = (stock, shares) => floor(shares * stock.Price + 0.5);
  const feeOf = (market, amount) => Math.max(1, floor(amount * market.cfg.FeeRate + 0.5));

  function affordable(market, stock, coins) {
    let count = Math.min(MAX_SHARES, floor(coins / (stock.Price * (1 + market.cfg.FeeRate))));
    while (count > 0) {
      const amount = gross(stock, count);
      if (amount + feeOf(market, amount) <= coins) break;
      count -= 1;
    }
    return Math.max(0, count);
  }

  // "25", "1.5k", "2m" -> a whole number, or null.
  function parseCount(text) {
    const match = /^(\d+(?:\.\d+)?)([km]?)$/.exec(text);
    if (!match) return null;
    return floor(Number(match[1]) * (match[2] === 'k' ? 1000 : match[2] === 'm' ? 1000000 : 1));
  }

  function holdingsOf(data) {
    if (!data.Stocks || typeof data.Stocks !== 'object' || Array.isArray(data.Stocks)) data.Stocks = {};
    return data.Stocks;
  }

  // Opens the market for a command, or replies with why it can't.
  function ready(interaction) {
    const market = open();
    if (!market) {
      fail(interaction, 'The stock data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
      return null;
    }
    if (market.saved.Enabled === false || market.cfg.Enabled === false) {
      fail(interaction, '🔒 The stock market is closed.');
      return null;
    }
    return market;
  }

  const complete = async (interaction) => {
    const loaded = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    const list = (loaded && loaded.Stocks && loaded.Stocks.List) || [];
    return interaction.respond(
      list
        .filter((stock) => stock.Ticker.toLowerCase().includes(typed) || stock.Name.toLowerCase().includes(typed))
        .slice(0, 25)
        .map((stock) => ({ name: `${stock.Ticker} ${stock.Name} (${stock.Sector})`.slice(0, 100), value: stock.Ticker })),
    );
  };

  // /stocks ----------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('stocks')
      .setDescription('Every stock price and its move today')
      .addStringOption((o) => o.setName('sector').setDescription('Only one sector, like tech')),
    async (interaction) => {
      const sector = String(interaction.options.getString('sector') || '').trim().toLowerCase();
      if (!shared.standalone()) return play.respond(interaction, `stocks ${sector}`.trim(), false);
      const market = ready(interaction);
      if (!market) return null;
      const shown = market.list.filter((stock) => !sector || stock.Sector.toLowerCase().startsWith(sector));
      if (shown.length === 0) return fail(interaction, `No sector like that. Sectors: ${market.sectors.join(', ')}`);
      const lines = shown.map((stock) => `\`${stock.Ticker.padEnd(5)}\` ${priceText(stock.Price).padStart(9)} ${pctText(todayPct(stock))}  ${stock.Name}`);
      return interaction.reply(shared.compact(`📈 **Stock market** (${market.saved.Mood} mood)\n${lines.join('\n')}\n\`/money stock\` for details, \`/money buystock\` to buy.`));
    },
  );

  // /stock -----------------------------------------------------------------------
  const stockEntry = add(
    new SlashCommandBuilder()
      .setName('stock')
      .setDescription('One company: price, range, chart and your stake')
      .addStringOption((o) => o.setName('ticker').setDescription('Ticker or name').setRequired(true).setAutocomplete(true)),
    async (interaction) => {
      const query = interaction.options.getString('ticker');
      if (!shared.standalone()) return play.respond(interaction, `stock ${query}`, false);
      const market = ready(interaction);
      if (!market) return null;
      const stock = findStock(market, query);
      if (!stock) return fail(interaction, 'No stock like that. See `/money stocks`.');
      let series = [...stock.History.slice(-23), stock.Price];
      if (series.length < 6) series = stock.Recent;
      let text = `📈 **${stock.Ticker} ${stock.Name}** (${stock.Sector}${stock.Div > 0 ? ', pays dividends' : ''}) ${priceText(stock.Price)} ${pctText(todayPct(stock))} today | Range ${priceText(Math.min(...series))} to ${priceText(Math.max(...series))} | ${sparkline(series)}`;
      const found = store.view(interaction.user.id);
      const holding = !found.error && found.data.Stocks ? found.data.Stocks[stock.Ticker] : null;
      if (holding) {
        const value = gross(stock, holding.Shares);
        const profit = value - holding.Cost;
        text += `\n💼 You own ${num(holding.Shares)} worth ${num(value)} | Cost ${num(floor(holding.Cost))} | ${signed(floor(profit + 0.5))} (${pctText(holding.Cost > 0 ? (profit / holding.Cost) * 100 : 0)})`;
      }
      return interaction.reply(text);
    },
  );
  stockEntry.autocomplete = complete;

  // /buystock --------------------------------------------------------------------
  const buyEntry = add(
    new SlashCommandBuilder()
      .setName('buystock')
      .setDescription('Buy shares')
      .addStringOption((o) => o.setName('ticker').setDescription('Ticker or name').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('amount').setDescription('Shares (25, 1k), coins to spend ($5000), max or half').setRequired(true)),
    async (interaction) => {
      const query = interaction.options.getString('ticker');
      const amount = String(interaction.options.getString('amount')).trim().toLowerCase().replace(/,/g, '');
      if (!shared.standalone()) return play.respond(interaction, `buy ${query} ${amount}`, false);
      const market = ready(interaction);
      if (!market) return null;
      const stock = findStock(market, query);
      if (!stock) return fail(interaction, 'No stock like that. See `/money stocks`.');

      const out = store.edit(interaction.user.id, (data) => {
        const balance = data.Balance;
        let shares;
        if (amount === 'max' || amount === 'all') shares = affordable(market, stock, balance);
        else if (amount === 'half') shares = affordable(market, stock, floor(balance / 2));
        else if (amount.startsWith('$')) {
          const coins = parseCount(amount.slice(1));
          shares = coins === null ? null : affordable(market, stock, Math.min(coins, balance));
        } else shares = parseCount(amount);
        if (shares === null) return { error: 'The amount is a number of shares (25, 1k), coins to spend ($5000), `max` or `half`.' };
        if (shares < 1) return { error: `Not enough coins for a share of ${stock.Ticker} (${priceText(stock.Price)} each).` };
        if (shares > MAX_SHARES) return { error: `You can buy at most ${num(MAX_SHARES)} shares at a time.` };
        const cost = gross(stock, shares);
        const fee = feeOf(market, cost);
        const total = cost + fee;
        if (total > balance) return { error: `${num(shares)} ${stock.Ticker} cost ${num(total)} coins with the fee. You have ${num(balance)}.` };
        const wait = cooldown(interaction.user.id, 3);
        if (wait) return { error: `Please wait ${wait}s.` };
        data.Balance -= total;
        const holdings = holdingsOf(data);
        const holding = holdings[stock.Ticker] || { Shares: 0, Cost: 0, Div: 0 };
        holding.Shares += shares;
        holding.Cost = floor((holding.Cost + total) * 100 + 0.5) / 100;
        holdings[stock.Ticker] = holding;
        // Buying a player company puts the coins in its treasury and issues the shares.
        if (stock.Player) {
          stock.company.Capital += total;
          stock.company.Outstanding += shares;
          market.save();
        }
        return { text: `📈 ${interaction.user} bought ${num(shares)} ${stock.Ticker} at ${priceText(stock.Price)} for ${num(total)} coins (fee ${num(fee)})` };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
    },
  );
  buyEntry.autocomplete = complete;

  // /sellstock -------------------------------------------------------------------
  const sellEntry = add(
    new SlashCommandBuilder()
      .setName('sellstock')
      .setDescription('Sell shares')
      .addStringOption((o) => o.setName('ticker').setDescription('Ticker or name').setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName('amount').setDescription('Shares (25, 1k), all or half').setRequired(true)),
    async (interaction) => {
      const query = interaction.options.getString('ticker');
      const amount = String(interaction.options.getString('amount')).trim().toLowerCase().replace(/,/g, '');
      if (!shared.standalone()) return play.respond(interaction, `sellstock ${query} ${amount}`, false);
      const market = ready(interaction);
      if (!market) return null;
      const stock = findStock(market, query);
      if (!stock) return fail(interaction, 'No stock like that. See `/money portfolio`.');

      const out = store.edit(interaction.user.id, (data) => {
        const holdings = holdingsOf(data);
        const holding = holdings[stock.Ticker];
        if (!holding) return { error: `You don't own any ${stock.Ticker}.` };
        let shares;
        if (amount === 'all' || amount === 'max') shares = holding.Shares;
        else if (amount === 'half') shares = Math.max(1, floor(holding.Shares / 2));
        else shares = parseCount(amount);
        if (shares === null || shares < 1) return { error: 'The amount is a number of shares (25, 1k), `all` or `half`.' };
        if (shares > holding.Shares) return { error: `You only own ${num(holding.Shares)} ${stock.Ticker}.` };
        const value = gross(stock, shares);
        const fee = feeOf(market, value);
        const proceeds = Math.max(0, value - fee);
        if (stock.Player && proceeds > stock.company.Capital) return { error: `${stock.Ticker}'s treasury (${num(floor(stock.company.Capital))} coins) can't cover that sale. Sell fewer shares.` };
        const wait = cooldown(interaction.user.id, 3);
        if (wait) return { error: `Please wait ${wait}s.` };
        if (stock.Player) {
          stock.company.Capital -= proceeds;
          stock.company.Outstanding = Math.max(0, stock.company.Outstanding - shares);
          market.save();
        }
        const costPortion = (holding.Cost * shares) / holding.Shares;
        holding.Shares -= shares;
        holding.Cost = Math.max(0, holding.Cost - costPortion);
        if (holding.Shares <= 0) delete holdings[stock.Ticker];
        data.Balance += proceeds;
        return { text: `📉 ${interaction.user} sold ${num(shares)} ${stock.Ticker} at ${priceText(stock.Price)} for ${num(proceeds)} coins (fee ${num(fee)}) | P/L ${signed(floor(proceeds - costPortion + 0.5))}` };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
    },
  );
  sellEntry.autocomplete = complete;

  // /portfolio -------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('portfolio').setDescription('Your stock holdings and how they are doing'), async (interaction) => {
    if (!shared.standalone()) return play.respond(interaction, 'portfolio', false);
    const market = ready(interaction);
    if (!market) return null;
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const rows = [];
    let value = 0;
    let cost = 0;
    let dividends = 0;
    for (const [ticker, holding] of Object.entries(found.data.Stocks || {})) {
      const stock = market.byTicker.get(ticker);
      if (!stock || !holding) continue;
      const worth = gross(stock, holding.Shares);
      value += worth;
      cost += holding.Cost;
      dividends += holding.Div || 0;
      rows.push({ worth, text: `\`${ticker.padEnd(5)}\` ${num(holding.Shares)} × ${priceText(stock.Price)} = ${num(worth)} (${signed(floor(worth - holding.Cost + 0.5))})` });
    }
    if (rows.length === 0) return interaction.reply({ content: '💼 You own no stocks. See `/money stocks`, then `/money buystock`.', flags: 64 });
    rows.sort((a, b) => b.worth - a.worth);
    const profit = value - cost;
    return interaction.reply({
      content: shared.compact(`💼 **Your portfolio:** worth ${num(value)} | Cost ${num(floor(cost))} | ${signed(floor(profit + 0.5))} (${pctText(cost > 0 ? (profit / cost) * 100 : 0)})${dividends > 0 ? ` | Dividends so far: ${num(floor(dividends))}` : ''}\n${rows.map((row) => row.text).join('\n')}`),
      flags: 64,
    });
  });

  // /company ---------------------------------------------------------------------
  // Player companies (the script's !company, !companies, !invest). The founder
  // pays CreateCost into the company's treasury and gets that many coins' worth
  // of shares. Buying pays into the treasury, selling pays out of it.
  const companyLine = (stock) =>
    `🏢 **${stock.Ticker} ${stock.Name}** | Owner ${stock.company.OwnerName || '?'} | Price ${priceText(stock.Price)} ${pctText(todayPct(stock))} | Treasury ${num(floor(stock.company.Capital))} | ${num(stock.company.Outstanding)} shares | Dividend ${((stock.company.Div || 0) * 100).toFixed(2)}%`;

  const companyEntry = add(
    new SlashCommandBuilder()
      .setName('company')
      .setDescription('Player companies: found one, invest, set a dividend, withdraw')
      .addStringOption((o) =>
        o
          .setName('action')
          .setDescription('What to do (default: show your company)')
          .addChoices(
            { name: 'info: one company (yours by default)', value: 'info' },
            { name: 'list: every player company', value: 'list' },
            { name: 'create: found a company (ticker + name)', value: 'create' },
            { name: 'invest: put coins into a company (ticker + amount)', value: 'invest' },
            { name: 'dividend: set your payout percent (amount)', value: 'dividend' },
            { name: 'withdraw: take coins from your treasury (amount)', value: 'withdraw' },
          ),
      )
      .addStringOption((o) => o.setName('ticker').setDescription('Ticker: 3 to 5 letters').setAutocomplete(true))
      .addStringOption((o) => o.setName('name').setDescription('For create: the company name'))
      .addStringOption((o) => o.setName('amount').setDescription('Coins (invest, withdraw: number, max or half) or percent (dividend)')),
    async (interaction) => {
      const action = interaction.options.getString('action') || 'info';
      const tickerText = String(interaction.options.getString('ticker') || '').trim();
      const nameText = String(interaction.options.getString('name') || '').trim();
      const amountText = String(interaction.options.getString('amount') || '').trim().toLowerCase().replace(/,/g, '').replace(/^\$/, '');

      // The script is running: it owns the market.
      if (!shared.standalone()) {
        const command =
          action === 'list' ? 'companies'
          : action === 'create' ? `company create ${tickerText} ${nameText}`
          : action === 'invest' ? `invest ${tickerText} ${amountText}`
          : action === 'dividend' ? `company dividend ${amountText}`
          : action === 'withdraw' ? `company withdraw ${amountText}`
          : `company ${tickerText}`;
        return play.respond(interaction, command.trim(), false);
      }

      const market = ready(interaction);
      if (!market) return null;
      const C = { Enabled: true, CreateCost: 25000, StartPrice: 10, MaxPerPlayer: 1, MaxCompanies: 30, NameLength: 24, MaxDiv: 0.01, WithdrawGap: 3600, WithdrawMax: 0.25, ...(market.cfg.Companies || {}) };
      if (!C.Enabled) return fail(interaction, '🔒 Player companies are closed.');
      const roblox = store.robloxOf(interaction.user.id);
      if (!roblox) return fail(interaction, 'You have not linked a Roblox account yet. Use `/link`.');
      const players = market.list.filter((stock) => stock.Player);
      const mine = players.find((stock) => String(stock.company.Owner) === String(roblox));

      if (action === 'list') {
        if (players.length === 0) return interaction.reply('🏢 No player companies yet. Found one with `/money company action:create`.');
        return interaction.reply(shared.compact(`🏢 **Player companies**\n${players.map((stock) => `\`${stock.Ticker.padEnd(5)}\` ${priceText(stock.Price).padStart(9)} ${pctText(todayPct(stock))}  ${stock.Name} (${stock.company.OwnerName || '?'})`).join('\n')}`));
      }

      if (action === 'info') {
        const stock = tickerText ? findStock(market, tickerText) : mine;
        if (!stock || !stock.Player) return fail(interaction, tickerText ? 'No player company like that. See `/money company action:list`.' : "You don't run a company. Found one with `/money company action:create ticker:<TICKER> name:<name>`.");
        return interaction.reply(companyLine(stock));
      }

      if (action === 'create') {
        const ticker = tickerText.toUpperCase();
        const name = nameText.replace(/[^A-Za-z0-9 \-'.&]/g, '').replace(/\s+/g, ' ').trim();
        if (!/^[A-Z]{3,5}$/.test(ticker) || name.length < 3 || name.length > C.NameLength) {
          return fail(interaction, `Give a ticker of 3 to 5 letters and a name of 3 to ${C.NameLength} characters. Founding costs ${num(C.CreateCost)} coins.`);
        }
        if (market.byTicker.has(ticker)) return fail(interaction, `The ticker ${ticker} is taken.`);
        if (market.list.some((stock) => stock.Name.toLowerCase() === name.toLowerCase())) return fail(interaction, 'A company with that name already exists.');
        if (players.filter((stock) => String(stock.company.Owner) === String(roblox)).length >= C.MaxPerPlayer) return fail(interaction, `You can only run ${C.MaxPerPlayer} ${C.MaxPerPlayer === 1 ? 'company' : 'companies'}.`);
        if (players.length >= C.MaxCompanies) return fail(interaction, 'The market has no room for more player companies.');
        const shares = floor(C.CreateCost / C.StartPrice);
        const ownerName = store.nameOf(roblox) || interaction.user.username;
        const out = store.edit(interaction.user.id, (data) => {
          if (data.Balance < C.CreateCost) return { error: `Founding a company costs ${num(C.CreateCost)} coins. You have ${num(data.Balance)}.` };
          const wait = cooldown(interaction.user.id, 3);
          if (wait) return { error: `Please wait ${wait}s.` };
          data.Balance -= C.CreateCost;
          holdingsOf(data)[ticker] = { Shares: shares, Cost: C.CreateCost, Div: 0 };
          const now = floor(Date.now() / 1000);
          market.saved.Companies.push({ Ticker: ticker, Name: name, Owner: Number(roblox), OwnerName: ownerName, Capital: C.CreateCost, Outstanding: shares, Div: 0, Founded: now, LastWithdraw: 0 });
          market.saved.Prices[ticker] = { Price: C.StartPrice, Open: C.StartPrice, Recent: [C.StartPrice], History: [] };
          const text = `🏢 ${ownerName} founded ${name} (${ticker})! Invest with \`/money company action:invest ticker:${ticker}\`.`;
          news(market, text);
          market.save();
          return { text };
        });
        if (out.error) return fail(interaction, out.error);
        if (out.result.error) return fail(interaction, out.result.error);
        return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
      }

      if (action === 'invest') {
        const stock = findStock(market, tickerText);
        if (!stock || !stock.Player || !amountText) return fail(interaction, 'Give a player company ticker and an amount of coins (a number, `max` or `half`). See `/money company action:list`.');
        const out = store.edit(interaction.user.id, (data) => {
          const budget = amountText === 'max' || amountText === 'all' ? data.Balance : amountText === 'half' ? floor(data.Balance / 2) : parseCount(amountText);
          if (budget === null) return { error: 'The amount is a number of coins, `max` or `half`.' };
          const shares = affordable(market, stock, Math.min(budget, data.Balance));
          if (shares < 1) return { error: `Not enough coins for a share of ${stock.Ticker} (${priceText(stock.Price)} each).` };
          const cost = gross(stock, shares);
          const fee = feeOf(market, cost);
          const total = cost + fee;
          const wait = cooldown(interaction.user.id, 3);
          if (wait) return { error: `Please wait ${wait}s.` };
          data.Balance -= total;
          const holdings = holdingsOf(data);
          const holding = holdings[stock.Ticker] || { Shares: 0, Cost: 0, Div: 0 };
          holding.Shares += shares;
          holding.Cost = floor((holding.Cost + total) * 100 + 0.5) / 100;
          holdings[stock.Ticker] = holding;
          stock.company.Capital += total;
          stock.company.Outstanding += shares;
          market.save();
          return { text: `📈 ${interaction.user} invested in ${stock.Name}: ${num(shares)} ${stock.Ticker} at ${priceText(stock.Price)} for ${num(total)} coins (fee ${num(fee)})` };
        });
        if (out.error) return fail(interaction, out.error);
        if (out.result.error) return fail(interaction, out.result.error);
        return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
      }

      // dividend and withdraw are for the owner.
      if (!mine) return fail(interaction, "You don't run a company. Found one with `/money company action:create ticker:<TICKER> name:<name>`.");

      if (action === 'dividend') {
        const percent = Number(amountText.replace(/%$/, ''));
        if (amountText === '' || !Number.isFinite(percent) || percent < 0 || percent > C.MaxDiv * 100) {
          return fail(interaction, `Give a percent from 0 to ${(C.MaxDiv * 100).toFixed(2)}. It is paid from the treasury every payout. Now ${((mine.company.Div || 0) * 100).toFixed(2)}.`);
        }
        mine.company.Div = percent / 100;
        market.save();
        return interaction.reply(`🏢 ${mine.Ticker} now pays a ${percent.toFixed(2)}% dividend.`);
      }

      if (action === 'withdraw') {
        const now = floor(Date.now() / 1000);
        const limit = floor(mine.company.Capital * C.WithdrawMax);
        const amount = amountText === 'max' || amountText === 'all' ? limit : parseCount(amountText);
        if (!amount || amount < 1) return fail(interaction, `Give an amount of coins or \`max\` (up to ${num(limit)} now, once every ${shared.duration(C.WithdrawGap)}). Taking money out lowers the share price.`);
        const remaining = (mine.company.LastWithdraw || 0) + C.WithdrawGap - now;
        if (remaining > 0) return fail(interaction, `⏳ You can withdraw again in ${shared.duration(remaining)}.`);
        if (amount > limit) return fail(interaction, `You can take at most ${num(limit)} coins right now.`);
        const before = mine.company.Capital;
        const out = store.edit(interaction.user.id, (data) => {
          mine.company.Capital -= amount;
          mine.company.LastWithdraw = now;
          mine.Price = roundPrice(mine.Price * (1 - (amount / before) * 0.5));
          data.Balance += amount;
          const text = `📉 ${store.nameOf(roblox) || interaction.user.username} took ${num(amount)} coins out of ${mine.Name} (${mine.Ticker}).`;
          news(market, text);
          market.save();
          return { text };
        });
        if (out.error) return fail(interaction, out.error);
        return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
      }

      return fail(interaction, 'Unknown action.');
    },
  );
  companyEntry.autocomplete = async (interaction) => {
    const file = shared.readJson(shared.SETTINGS) || {};
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    const list = (file.Stocks && Array.isArray(file.Stocks.Companies) ? file.Stocks.Companies : []).filter((c) => c && typeof c.Ticker === 'string');
    return interaction.respond(
      list
        .filter((c) => c.Ticker.toLowerCase().includes(typed) || String(c.Name).toLowerCase().includes(typed))
        .slice(0, 25)
        .map((c) => ({ name: `${c.Ticker} ${c.Name}`.slice(0, 100), value: c.Ticker })),
    );
  };

  // /market ----------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('market').setDescription('Market mood, index, biggest movers and the latest news'), async (interaction) => {
    if (!shared.standalone()) return play.respond(interaction, 'market', false);
    const market = ready(interaction);
    if (!market) return null;
    const now = indexValue(market, false);
    const before = indexValue(market, true);
    const sorted = [...market.list].sort((a, b) => todayPct(b) - todayPct(a));
    const line = (stock) => `${stock.Ticker} ${pctText(todayPct(stock))}`;
    const headlines = market.saved.News.slice(0, 4).map((entry) => entry.Text);
    return interaction.reply(
      shared.compact(
        `📊 **Market:** ${market.saved.Mood} mood | Index ${now.toFixed(0)} ${pctText(before > 0 ? ((now - before) / before) * 100 : 0)} today\n` +
          `🚀 Winners: ${sorted.slice(0, 3).map(line).join(' | ')}\n` +
          `💥 Losers: ${sorted.slice(-3).reverse().map(line).join(' | ')}` +
          (headlines.length ? `\n${headlines.join('\n')}` : ''),
      ),
    );
  });
};
