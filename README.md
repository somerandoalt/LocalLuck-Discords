# LocalLuck Discord bot

A Discord bot that shares coins and items with the LocalLuck Roblox script. This
is the first stage: the core economy. More of the script gets ported over time.

## What it does today

| Command | What it does |
|---|---|
| `/link`, `/unlink` | Link your Discord account to your Roblox account |
| `/bal [user]` | Coins, items, bank and net worth |
| `/daily` | Daily bonus (300 coins, 24 hours) |
| `/flip`, `/dice`, `/wheel` | Coin flip, 2d6 vs the house, roulette (same payouts and bet limits as the script) |
| `/give user amount` | Give coins to another linked player |
| `/top` | Top 10 by net worth (wallet + bank + items) |
| `/inv`, `/sell` | See and sell items (cars and shop items are sold in Roblox) |
| `/cases`, `/case`, `/store caseodds` | List, open (with name autocomplete) and see the odds of cases |
| `/sticker`, `/items stickers` | List, open and view sticker capsules |

**Tasks and stash (work without the script):** `/games task` gives a quiz or maths question (Answer button opens
a form, or use `/games answer`; Skip button; `/games task action:stats`), with the script's difficulties, timers,
streak bonus, hourly limit and coin or case item rewards. Like the script, tasks and streaks are not saved.
`/store buycase`, `/store buysticker` and `/store stash` keep unopened cases and capsules in the same `Stash` record the script
uses (no inventory slots); open them with `/case stash:true` and `/sticker stash:true`. Run `!exportbot` once.

**Trading (works without the script):** `/trade @user` asks someone; once they press Accept a panel appears
with **Offer coins**, **Offer items** (inventory ids from `/inv`, or `last`), **Remove**, **Confirm** and
**Cancel** buttons. Changing an offer clears both confirmations, and everything is checked again when the trade
completes (coins, items, inventory space). Traded items get new ids and are removed without payment in the
script. Up to 8 items per side; requests expire after 60 seconds and idle trades after 3 minutes. Umamusume,
limited and Doki pulls can only be traded in the script. Trades started in Discord and in Roblox are separate.

**Crime:** `/crimes crime`, `/crimes rob` (NPC targets, the bank vault, or `player:@user`), `/crimes security`, `/crimes wanted`, `/crimes jail`,
`/crimes bail` and `/crimes escape` use the script's odds, loot, fines, jail times, security, levels, skills and classes
(exported to `botdata.json`; run `!exportbot`). State is `crime.json`, shared with the script, so like the
lottery and taxes only one side runs it: while the script is online the bot hands the command to it, while it
is offline the bot runs it.

**Upgrades:** `/crimes upgrades` (script: `!upgrades`) sells permanent coin-bought ranks: Storage (+25 inventory slots per rank), Crime Network, Hunter Gear, Fortified Home and Case Opener (`/case` starts at 25 at once, +15 per rank up to 100). Prices and effects live in `Config.Crime.Upgrades` and reach the bot through `!exportbot`.

**Police and levels:** `/crimes cop`, `/crimes patrol`, `/crimes track`, `/crimes arrest`, `/career level`, `/career skills`, `/career train`, `/career class` and
`/career respec` are native too, with the script's hunter rules, trails (kept in the bot's memory, they go cold after
a few minutes), levels, skills and classes. While the script is offline the bot also runs the NPC police
every 20 seconds: heat cools, jail ends, and wanted players can be arrested and fined. The bot DMs the player
about arrests and releases. Your driven car adds its getaway bonus to `/crimes rob` and its pursuit bonus to `/crimes track`
and `/crimes arrest` (the car wears with use and can break down), and while you drive a car with illegal mods the
police keep you wanted (one star per mod). Jail locks every command except info, crime, bank-free ones like
`/bal`, `/inv`, `/top`, `/career job`, `/crimes bail` and `/crimes escape`, the same list the script allows.

**Events:** the weekend multiplier (daily, work, tasks, patrol, NPC robberies, and sales or bets if the host
includes them), the XP boost (crime and hunter XP, and `/work` shifts count more toward promotions) and the
luck boost (cases, capsules, promotions) are applied. While the script is online its live state is used. While
it is offline the bot works the weekend out from the same settings and calendar and runs its own random boosts
on the same schedule rules (in memory only, like the script). They show on the #events board. Run `!exportbot` so the bot has the event settings.

**Group features:** `/games rain amount winners` drops coins in the channel and the first players to press Catch share them
(unclaimed coins go back to you after a minute). `/games giveaway prize minutes winners` runs a timed giveaway people join
with a button (admins can add `free:true`). `/crimes heist` opens a crew lobby (2 to 6 players, Join and Go buttons): more
crew means better odds, loot is shared, a failure fines everyone and can jail them. Heat and jail from a heist only
apply while the script is offline (the bot owns `crime.json` then). Escrowed rain and giveaway coins are kept in
`data/group.json`, so a restart refunds rains and resumes giveaways.

**Pictures:** `/auto dealership` and the other car replies show a photo of the car (Wikipedia page images, looked up
once and saved in `car-images.json`). Shop items show their emoji as a picture. Skins that do not exist in CS (made-up guns like "Rifle | Neon Vein", Field Gloves, Tactical Knife, Ember Blade, and glove finishes CS never had) show a real stand-in of the same kind, chosen by the item name so it is always the same one. `/items shop item:3 preview:true`
and `/auto dealership buy:5 preview:true` let you look without buying.

**Shop and cars (work without the script):** `/items shop`, `/items shopinv`, `/auto dealership`, `/auto garage`, `/auto drive`, `/auto park`,
`/auto mechanic` and `/auto chopshop` use the script's items, cars, mods, prices, wear and repair maths (exported to
`botdata.json`, so run `!exportbot`). Cars are the same inventory items with a `Car` record as in the script.
Repairs, mods and driving done in Discord reach the script as edits while the player is in the server.

**Lottery and taxes** (`/money lottery`, `/money tax`, `/money vault`) are shared games, so one side runs them at a time.
While the Roblox script is online (it polls the bot, so keep `Config.Sync.Enabled = true` whenever
the script runs) the bot hands these commands to it. While the script is offline the bot runs
them itself using the same files (`settings.json` for the lottery, `tax.json` for taxes): it
holds the six hour draws and pays winners straight into their saved data, and takes tax into
the vault. The script picks the files up when it starts. Tax evasion penalties (the wanted level)
and robbing the vault need the script's crime system, so an unpaid bill just stays due until the
script is running again.

**Works without the script running:** coins, daily, flip/dice/wheel, give, top, inventory and
sell, cases and stickers, `/blackjack` (Hit / Stand / Double buttons), and the admin tools'
data edits. The case and job lists need `botdata.json` to have been exported once by the
script (it stays on disk). Bank and jobs also work offline, using that same file. Still needing
the script (through `/career do`): stocks, lottery, taxes, crime, cars, shop, stash, tasks, trading
and `/admin host` + `/admin rig` changes to live script settings.

**Everything else (`/career do`):** `/career do command:<name> args:<...>` runs any player command of the
script (stocks, lottery, taxes, crime, cars, shop, stash, tasks, trading, blackjack...) for your
linked account, in the script itself, whether or not you are in the Roblox server. The
script must be running with sync on, and the answer takes a few seconds (it rides on the 3
second poll). Shortcuts: `/money lottery`, `/money tax`, `/blackjack`, `/crimes crime`,
`/crimes wanted`. Replies get prompts when needed: a **Confirm** button when the script says
"say ... confirm", **Hit / Stand / Double** buttons for blackjack, and an **Enter arguments**
form when a command answers with its usage line. Limits: the script answers as a stand-in for
players who are offline, so commands that need a real character or another player to be in the
server (robbing someone present, trading with a person, near-host rules, UNO and Wordle) may not work.

**Jobs:** `/work`, `/career job`, `/career jobs`, `/career apply`, `/career path` and `/career resign` use the script's industries,
roles, tiers, pay, tips, raise and hire chances (exported to `botdata.json`; run `!exportbot`
after changing them). Careers are saved in the same `Job` record as the script, and rigging
luck applies to raises and applications. The weekend multiplier and XP boost event apply to shifts.

**Bank:** `/money bank`, `/money deposit`, `/money withdraw`, `/money loan` and `/money repay` use the script's own rates,
credit limit and interest rules (exported in `botdata.json`, so run `!exportbot` after
changing them). Interest is worked out by the bot while the player is away and by the
script while they are in the Roblox server; deposits and loans made in Discord during
a session are sent to the script as edits.

**Host panel from Discord (admins only):**
- `/admin host run command:<name> args:<...>` runs any of the script's host commands (`!setjackpot`,
  `!weekendmult`, `!taxnow`, `!setlevel`, `!stockmood`...) in the Roblox script and shows
  what it answered. `/admin host list` shows them all. The script must be running with sync on;
  commands are picked up on its next 3 second poll.
- `/admin rig` has `favor`, `unfavor`, `rig`, `unrig`, `force`, `unforce`, `bypass`, `unbypass`,
  `admin` and `list`. The script keeps the rigging, and the bot's own games read a copy:
  luck (best of N rolls) in `/flip`, `/dice`, `/wheel`, `/case` and `/sticker`; bypass of
  the max bet and cooldowns; forced case and sticker rolls (rarity, StatTrak, wear, name,
  `seedN`, `gem`). Forced spin and pull rolls only exist in the script. A forced roll
  used in Discord is counted off in the script too.
- Run `!exportbot` once after updating so the bot knows the command list.

**Admin:** `/admin admin` (set `ADMIN_IDS` in `.env` to your Discord id) has `setbalance`,
`addcoins`, `giveskin`, `resetdaily`, `view`, `reset` and `fake`. Pick a Discord
user who linked, or a `roblox_id`. Changes work while the player is in the Roblox
server, except `reset`, which needs them out of it. Script-only host commands (rigging,
events, stocks, taxes, crime levels, panel settings) change live script state and
are not in the bot.

`/case` shows an image of the exact skin pulled (right wear and StatTrak, and the
right Doppler phase) plus its pattern tier, seed and fade %. Patterns use a port of
the script's pattern engine, fed from `botdata.json`, so a Blue Gem or Phase 2 means
the same in Discord and in the script. Images come from the public ByMykel CSGO-API
list, downloaded once into `skin-images.json` (refreshed weekly); if it can't be
fetched the item just shows without a picture. Run `!exportbot` once in the script
so `botdata.json` includes the pattern data.

Case and Souvenir drop odds match CS2 (Mil-Spec 79.92%, Restricted 15.98%,
Classified 3.2%, Covert 0.64%, Gold 0.26%); run `!exportbot` after changing them.

Cases and capsules use the script's own prices, items, wears and odds: the
script writes them to `SpinGame/botdata.json` ten seconds after it starts (and
every 10 minutes, or with the host command `!exportbot`), and the bot reads that
file, so the two always match. Seasonal and limited-stock cases and capsules
that are not on sale are left out because the bot can't use up the script's
stock. Items opened in Discord have no paint seed; the script gives them one
(without changing the value) the next time it loads them. Applying stickers to
skins is `/items applysticker`. Opening 5 or more cases or capsules at once pays the multi-open bonus in coins (the items are kept, only the bonus is paid).

Pulls and spins: `/pull game count` (Umamusume, limited crate, Doki; pity, duplicate refunds, luck and forced
pulls from the host panel), `/games dex game` (your collection), `/games pullodds`, and `/spin`. Collections are saved in your
player file and sync to the script. The spin's jackpot pool belongs to the script while it is online (the bot hands
`/spin` over); offline the bot keeps its own pool in `data/spin.json`. Pulls can be traded in `/trade`.
Run `!exportbot` once so the pull and spin data reach `botdata.json`.

Item tools: `/spin count` is the multi spin (bonus tiers from the script), `/items applysticker sticker skin count` puts
stickers on a skin (used up, value bonus capped like the script) and `/items name` / `/items unname` set item nicknames. Changed
items sync to the script as `itemset` edits.

Trade-ups: `/items tradeup rarity:<rarity>` previews a contract with your cheapest skins (or `ids:` to pick them), and
`confirm:true` signs it. Same rules as the script: 10 skins (5 Covert) into 1 of the next rarity, wear is the average,
value is the script's payback share of what went in.

Stocks: `/money stocks`, `/money stock`, `/money buystock`, `/money sellstock`, `/money portfolio` and `/money market`. The market is shared state in
`settings.json`: while the script is online it runs the market and the bot hands these over; offline the bot runs the
same price model itself, playing missed ticks forward when a stock command is used. Player companies can be bought and
sold, but creating and managing them (`!company`) and dividend payouts stay in the script.

Companies: `/money company` founds a player company, shows one, lists them, invests, sets the dividend and withdraws from
the treasury (the script's `!company`, `!companies` and `!invest`).

Trading pulls: the `/trade` panel has an **Offer pulls** button. Type the pull game and the name, like
`uma Gold Ship, doki Monika (Piano)`. One copy moves per entry.

Seasons and limited stock: seasonal cases and capsules are only sold in their season and limited cases have a shared
stock (`/store seasons`, `/store supply`). The stock lives in `limited.json`: the script owns it while online (the bot hands
limited cases over), the bot while offline. Seasons use the calendar of the machine the bot runs on. `/store event` shows
the luck boost, XP boost, weekend event and seasons that are running.

Souvenir packages: `/store packages`, `/store package` (with an event and a count), and `/store souvenir` (your skins, events,
odds). Seasonal packages follow the season calendar. `/items showcase` shows one item with its rank, stickers,
pattern and pull odds.

Wordle: `/games wordle` (start, hard mode, stats, give up) and `/games guess`, with the script's word list and scoring; replies
are private. UNO: `/games uno` opens a lobby in the channel (join, add up to 3 computer players, start); the table is
public, your hand is private and played with buttons and menus (challenge, draw, pass, call UNO, catch).
`/items fav` protects items from `/sell all`, `/items pattern` shows paint seeds and tiers.

`/items pairs` lists matching gun and glove pairs, and `/sell` now sells `pairs`, `souvenir`, several ids or a name, with
the pair bonus and favourites kept. `/games info` shows spin odds, spin payouts, the update log and who is gambling.

Everything the script can do has a bot version now, except the Roblox-only host tools (panel, `!fake`).

## Folder layout
`src/index.js` and `src/commands.js` start the bot. `src/core` holds shared plumbing (store, api, host, events,
gamedata, play...), `src/games` the games (blackjack, pulls, UNO, Wordle, lottery, stocks, tasks), `src/items`
cases, stash, trade, showcase, Souvenir, seasons, pairs and item tools, `src/economy` bank, jobs, taxes and cars,
and `src/social` crime, groups, admin, rigging and `/games info`. The `data` folder, `.env` and image caches stay next to
`src` as before. The script still has
all of them, and anything the script changes shows up in the bot.

## How sharing works

The bot keeps one JSON file per Roblox UserId, in the same format the script
uses. The script talks to the bot over a small local HTTP API (`127.0.0.1`,
protected by a token):

- When the script first touches a player it loads their data from the bot
  (falling back to its own file if the bot is down, or if the bot has nothing).
- Every save the script makes is also sent to the bot.
- **The bot works whether or not the player is in the Roblox server.** While a
  player is in the server the script keeps their data in memory, so the bot
  can't just rewrite the file. Instead the bot queues each change (coins, daily
  claim, items sold) and the script asks for them every 3 seconds
  (`Config.Sync.Poll`), applies them, and confirms with its next save. Anything
  not yet confirmed is added to what the script saves, so neither side
  overwrites the other. Wins and losses from either side add up.

If the bot is off, the script keeps working from its local files. Anything a
player did only in Discord is picked up the next time they are loaded.

## Setup

1. Install Node.js 18 or newer.
2. In the Discord Developer Portal create an application and a bot. Copy the
   bot token and the application ID. Invite it with the `bot` and
   `applications.commands` scopes.
3. In this folder:
   ```
   npm install
   copy .env.example .env
   ```
   Fill in `.env` (`DISCORD_TOKEN`, `CLIENT_ID`, optionally `GUILD_ID`, and a
   long random `API_TOKEN`). To bring in your existing progress, set
   `PLAYERS_DIR` to the script's `SpinGame/players` folder, for example
   `C:/Users/Celeste/AppData/Local/Volt/workspace/SpinGame/players`.
4. Start it: `npm start`
5. In `Config/Settings.lua` set `Config.Sync.Enabled = true` and
   `Config.Sync.Token` to the same value as `API_TOKEN`.
6. Each player runs `/link` in Discord, then says `!link` followed by the three words the bot gave them (for example `!link apple river moon`; words, because Roblox hides random letters and numbers) in the Roblox
   server. The bot messages them when it worked.

Your executor needs a `request` function (most have one). The bot has to be
running whenever you play if you want changes to sync live.

## Notes and limits

- The bot has no stock values
  yet, so its net worth is a little lower than the script's `!top`.
- A change made in Discord reaches the game within a few seconds. If a player
  spends the same coins in the game in that moment, their balance floors at 0
  rather than going negative. Selling an item in Discord that they just sold in
  the game pays nothing twice, but Discord's reply may show the older value.
- Players only get Discord commands after linking, because the script's data is
  keyed by Roblox UserId.
- Keep `API_TOKEN` private. The API only listens on `127.0.0.1`, so it is not
  reachable from other computers.

## Command groups
Most commands live inside a few grouped commands so the bot stays far below Discord's limit of 100 global commands
(it uses 28). Type the group and pick a subcommand: `/money loan`, `/crimes rob`, `/games uno`...

| Group | Holds |
| --- | --- |
| `/admin` | admin actions, `rig` and `host` tools |
| `/money` | bank, deposit, withdraw, loan, repay, tax, vault, lottery, stocks, company |
| `/career` | jobs, apply, path, level, skills, train, class |
| `/crimes` | crime, rob, heist, wanted, jail, cop, patrol... |
| `/auto` | dealership, garage, drive, park, mechanic, chopshop |
| `/items` | showcase, fav, pattern, pairs, name, stickers, tradeup, shop |
| `/store` | buycase, buysticker, stash, package, souvenir, seasons, supply, event |
| `/games` | wordle, guess, uno, task, rain, giveaway, dex, info |

**Adding a feature:** write it as a normal command in a file (`add(new SlashCommandBuilder()...)`), then add its
name to a group in `GROUPS` at the bottom of `src/commands.js`. Its options, autocomplete and handler need no
changes. `core/fold.js` checks Discord's limits (25 subcommands and about 8000 characters per command) when the
bot starts and says which group to split. A command left out of every group stays top-level.

## Mayors and elections
`/mayor` shows the current mayor, the three candidates for the next term, lets linked players vote
(`/mayor action:vote candidate:<name>`, one vote each, changeable) and lists past mayors. A term lasts
`MAYOR_TERM_HOURS` (default 96); when it ends the most voted candidate takes over (ties and no votes are
decided randomly) and a new election starts. The #mayor-voting post shows the new mayor.

Each of the 8 mayors changes the game a little, usually with a downside: coin boosts on some winnings
(Games, Bets, Daily, Sales, Refunds, Work, Tasks), an XP boost, +1 luck, or a different tax rate (Bruno doubles
tax bills to "tax the rich", Marina halves them). The perks are smaller than the random events and **stack**
with them: a weekend x3 and a mayor's +20% pays x3.6. The bot owns the election and the state is in
`data/mayor.json`. While the Roblox script is online it receives the mayor with every poll and applies the same
perks there (`!mayor` shows them in chat); voting is Discord only. `/event` also lists the mayor.
To add or change a mayor, edit the `MAYORS` table in `src/core/mayor.js`.

## Live channels

The bot keeps these channels up to date. Each has one message that is edited in place
(ids are saved in `data/boards.json`; delete a message and it is posted again). Channel ids
can be changed in `.env` (see `.env.example`).

- **#events**: weekend, luck and XP boosts, host events (`!hostevent`, while the script is
  online), the mayor and a short recent history. It replaces the old boost messages.
- **#seasons**: running seasons, seasonal items on sale, limited stock, fixed supply skins
  and what opens next.
- **#mayor-voting**: the current mayor and candidates with their ups and downs. React to
  vote (linked accounts only, one vote each). A new post is made each term.
- **Updates**: every changelog entry, posted once, several to a message. New entries appear by
  themselves from the script's changelog (`!addupdate`, or `Config.Changelog`; sent with each
  data export) and from `src/updates.json` for bot updates. Edited entries are edited in place.
- **#suggestions**: buttons to send an idea or bug report and to view everything sent.
  Repeats and spam are flagged or rejected.
- **Review channel**: every suggestion, with buttons for `ADMIN_IDS` to mark it Added,
  In the works, Backburner or Blocked.

Bot permissions needed in these channels: View Channel, Send Messages, Embed Links, Read
Message History; in #mayor-voting also Add Reactions and Manage Messages.

## Daily sticker sale

`/store stickersale` (`!stickersale`): a few stickers with limited stock, new every day at
00:00 UTC, also shown on the #seasons board. Slots, odds, stock and prices are
`Config.StickerSale`.

## Taxes and the public fund

All numbers are `Config.Tax` (run `!exportbot` after changing them).

- **Net worth** is wallet + savings + shares + item values - debt.
- **Bill** (every few hours): 1% up to 10k, 2% up to 100k, 4% up to 500k, 5% up to 1m, 1% above.
  A bill never takes more than half of coins + savings + shares.
- **Wealth tax**: from 1m net worth, at least 2% of net worth per day; bills already paid count.
- **Who is billed**: players with 3 or more actions who played in the last 24 hours, plus 2 hours
  per visit, up to 7 days. Returning players get a short grace period.
- **Paying**: `/money tax action:pay`, the `amount` option for part of it, or "selling shares".
- **`/money fund`** (`!fund`): daily dividend or relief from the vault, or a server luck boost.

While the script is offline the bot bills players after their commands. Penalties for unpaid bills
only happen in the script.

## Playing without linking, and other servers

Linking is optional. Anyone can use the bot straight away and gets a Discord profile (a player
file with a number above 9,000,000,000,000, kept in `data/links.json`). `/link` switches to the
Roblox account; `/unlink` switches back. The two are not merged.

To use the bot in other servers: set `COMMANDS_GLOBAL=true` in `.env`, restart, and invite it
with the `bot` and `applications.commands` scopes (in the Developer Portal, "Public Bot" must be
on for others to invite it). Coins, shop stock, the vault, the mayor and leaderboards are shared by
all servers. The live channels stay in your server. `/admin` only works for `ADMIN_IDS`.

## Adding the bot to a server

For the bot owner, once: set `COMMANDS_GLOBAL=true` in `.env`, turn on **Public Bot** in the
Developer Portal and restart. The console prints the invite link (also `/setup action:invite`).

For server owners (needs **Manage Server**):

- `/setup action:create channels`: the bot makes a Local Luck category with a channel per board.
- `/setup action:one channel channel:#bot`: every board in one channel.
- `/setup action:choose channels events:#a seasons:#b ...`: pick them one by one.
- `/setup action:show` and `/setup action:turn off`.

Boards: events, seasons, mayor voting, updates and the suggestion panel. Suggestions from every
server go to the bot owner's review channel.

## Server log

Channel 1577636119040757882 (`SERVER_LOG_CHANNEL_ID` in `.env` to change it) gets an overview of every
server the bot is in (members, online, owner, channels, roles, boosts, dates, command use, boards)
and a message when the bot is added or removed. Servers joined earlier are recorded on the first
start. Command counts begin with this update. Servers that only added the commands show up once
someone there uses one.

## Server admins and server leaderboard

Anyone with **Manage Server** (or Administrator) in a server is a server admin there, and can promote
others with `/serveradmin promote`. Server admins can only use the commands that stay inside their
own server, because coins and items are shared by every server:

- `/serveradmin block user:@name reason:...`, `unblock`, `blocked`: a blocked person can't use the bot in
  that server (their coins, items and other servers are untouched). Server staff and the bot's
  admins can't be blocked.
- `/serveradmin promote`, `demote`, `team`: who counts as a server admin (promoting needs Manage Server).
- `/top scope:this server only`: ranks the people who have used the bot in that server.

Coins, items, rigging and global events stay with the bot's admins (`/admin`, `/botadmin`).
Saved in `data/servers-mod.json`; the server board fills as people use commands.

## Server events and budgets

Server admins (see above) can run events for their own server with `/serverevent`, paid from that
server's **budget**:

- `rain amount winners seconds`: the first players to press **Catch** share the coins. Catchers must
  have used the bot in that server for 30+ minutes, and one person can catch at most 5,000 coins a day.
- `luck level hours`: extra lucky rolls on cases, capsules, Souvenir packages, pulls and promotions for
  players in that server (4,000 budget per level per hour, one at a time).
- `announce message`: a message from the bot, mentions off, one per 10 minutes. No budget needed.
- `budget`: what the server can spend and its last events. Bot owners also have `topup`.

Budget: every server earns 5,000 a day plus 250 per player active in the last 24 hours (at most 100,000 a
day) and can store up to 3 days of it, so the coins a server can create stay small. Change the limits with
`SERVER_BUDGET_BASE`, `SERVER_BUDGET_PER_ACTIVE`, `SERVER_BUDGET_MAX_DAILY`, `SERVER_BUDGET_STORE_DAYS`,
`SERVER_RAIN_MAX_PER_CATCH`, `SERVER_RAIN_MAX_PER_PERSON_DAY`, `SERVER_RAIN_MIN_AGE_MINUTES` and
`SERVER_LUCK_COST` in `.env`.

Storage is tiny: one record of about 300 bytes per server in `data/server-events.json` (1,000 servers is
about 0.3 MB), plus the player lists in `data/servers-mod.json` (about 40 bytes per player per server).
Server luck only applies to commands the bot runs itself, not ones handed to the Roblox script.

## Staff, leaderboards and tax

Bot owners and admins, and the script's hosts and rig admins, can give, rig or spawn things. While they
can, they are left off `/top`, `!top` and host contests, and pay no tax (an open bill is dropped).
Server admins are not staff. The script learns the bot admins' linked accounts from the sync, and the bot
learns the script's staff the same way.

## Tutorial channel

A short how-to-play message that the bot posts once and keeps up to date. Server managers choose the
channel with `/setup action:choose channels tutorial:#channel`; your server's default is 1579844389063368775
(`TUTORIAL_CHANNEL_ID` in `.env`). The text is in `src/social/boards.js` (`tutorialBoard`).

## Bot admins

`/botadmin action:add user:@name` (or a user ID). `remove` and `list` work the same way. Only the
owners in `ADMIN_IDS` can add or remove admins. An admin can use `/admin` and the review buttons,
which affect the shared economy in every server.

## Adding your own cases and skins

All cases live in `Config/Settings.lua`. The bot reads them from the script, so edit the script, reload it, run `!exportbot`, then use `/case`.

1. Add an entry inside `Cases = {`:

```lua
mycase = {
    Name = "My Case",
    Aliases = {"mine"},
    Price = 500,
    NoGloves = true,
    Items = {
        milspec = {"P250 | First Skin"},
        restricted = {"MP9 | Second Skin"},
        classified = {"AWP | Third Skin"},
        covert = {"AK-47 | Fourth Skin"},
        rare = {"★ Bayonet"},
    },
},
```

2. Add `"mycase"` to `CaseOrder`.
3. Skins are just names written `Weapon | Skin` (knives and gloves start with `★`). Pictures are matched by name; made-up names get a stand-in picture. A name ending in a pattern finish (Case Hardened, Fade, Doppler, Kami...) also rolls patterns.
4. Every case needs at least one item in **every** rarity listed in `Rarities`.

**Rarities** are shared by all cases (`Rarities = {`: Key, Name, Emoji, Weight, ValueMult; weights total 10000). Changing a Weight or ValueMult is safe. A brand new rarity must be given items in every case, and trade-ups will not include it without extra code.

**Limited stock:** add `mycase = {Max = 1000}` to `Config.Limited.Cases` in `Items/Seasons.lua` (add `RestockMinutes = 60` to refill).

**Fixed-supply skins (Contraband):** add an entry to `ContrabandItems`:
`["AWP | Third Skin"] = {CaseKey = "mycase", Cap = 100, Replacement = "AWP | Other Skin", RarityName = "Contraband", Emoji = "🟠", ValueMult = 10, Retired = false}`.
The replacement must be a different skin. Set `Retired = true` to end it early.

### Pictures for cases and skins

A real CS case name (like Huntsman Weapon Case) gets its case picture automatically, and real skin names get skin pictures. To use your own, edit `custom-images.json` next to the bot (no restart needed):

```json
{
  "cases": { "mycase": "https://example.com/case.png" },
  "skins": { "AK-47 | Fourth Skin": "https://example.com/skin.png" }
}
```

Cases can be named by key or full name; skins by the exact name. Links must be direct image links that start with `http`. A case can also set `Image = "https://..."` in `Config/Settings.lua` (run `!exportbot` after). Order used: `custom-images.json`, then `Image`, then the automatic picture.
