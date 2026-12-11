'use strict';

const fs = require('fs');
const path = require('path');

// Tiny .env reader so no extra package is needed.
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) process.env[match[1]] = match[2];
  }
}

const { Client, GatewayIntentBits, Partials, MessageFlags, REST, Routes } = require('discord.js');
const { commands } = require('./commands');
const api = require('./core/api');
const play = require('./core/play');
const blackjack = require('./games/blackjack');
const tasks = require('./games/tasks');
const trade = require('./items/trade');
const crime = require('./social/crime');
const group = require('./social/group');
const uno = require('./games/uno');
const events = require('./core/events');
const anim = require('./core/anim');
const store = require('./core/store');
const activity = require('./core/activity');
const taxes = require('./economy/taxes');
const serverlog = require('./social/serverlog');
const servers = require('./core/servers');
const serverevent = require('./social/serverevent');

const { DISCORD_TOKEN, CLIENT_ID, GUILD_ID } = process.env;
const API_PORT = Number(process.env.API_PORT) || 3000;
const API_TOKEN = process.env.API_TOKEN || '';

if (!DISCORD_TOKEN || !CLIENT_ID) {
  console.error('Set DISCORD_TOKEN and CLIENT_ID in DiscordBot/.env (see .env.example).');
  process.exit(1);
}

// Reactions are for mayor voting; partials let old posts still be voted on after a restart.
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessageReactions],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User],
});
const byName = new Map(commands.map((command) => [command.data.name, command]));

group.setClient(client);
const suggest = require('./social/suggest');
const boards = require('./social/boards');
require('./core/channels').setClient(client);
boards.start(client);
client.once('clientReady', () => suggest.start().catch((error) => console.warn('Suggestion panel failed:', error.message)));

client.once('clientReady', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const saved = store.allPlayerIds().length;
  console.log(`Player data folder: ${store.PLAYERS_DIR} (${saved} player files)`);
  if (saved === 0) console.warn('NO PLAYER FILES FOUND. If you expected saved progress, stop the bot and check PLAYERS_DIR and the data folder.');
  if (!require('./core/gamedata').get()) console.warn('No botdata.json yet: case lists stay empty until the script uploads it (!exportbot).');

  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const body = commands.map((command) => command.data.toJSON());
  try {
    // COMMANDS_GLOBAL=true makes the commands work in every server the bot is in
    // (and removes the one-server copies, so they don't show twice).
    const guildOnly = GUILD_ID && String(process.env.COMMANDS_GLOBAL).toLowerCase() !== 'true';
    if (guildOnly) await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
    else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body });
      if (GUILD_ID) await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: [] });
    }
    console.log(`Registered ${body.length} slash commands${guildOnly ? ' for the guild' : ' globally'}.`);
  } catch (error) {
    console.error('Could not register slash commands:', error);
  }
});

require('./social/setup').start(client, CLIENT_ID);
serverlog.start(client);
serverevent.start(client);

client.on('interactionCreate', async (interaction) => {
  if (interaction.isAutocomplete()) {
    let entry = byName.get(interaction.commandName);
    if (entry && entry.resolve) entry = entry.resolve(interaction);
    if (entry && entry.autocomplete) {
      // Discord shows "Loading options failed" if this errors or takes over 3s.
      const age = Date.now() - interaction.createdTimestamp;
      try {
        await entry.autocomplete(interaction);
      } catch (error) {
        console.error(`Options for /${interaction.commandName} failed (started ${age}ms after typing):`, error.message);
      }
    }
    return;
  }
  // Blocked here by the server's own staff (see /serveradmin).
  if (servers.isBlocked(interaction)) {
    await interaction.reply({ content: '🚫 A server admin has blocked you from using the bot in this server. Ask them if you think that is a mistake.', flags: MessageFlags.Ephemeral }).catch(() => {});
    return;
  }
  // Every command and button counts as playing (taxes only bill active players).
  store.setProfileName(interaction.user.id, interaction.user.username);
  activity.touch(store.robloxOf(interaction.user.id));
  if (interaction.isButton() || interaction.isModalSubmit() || interaction.isStringSelectMenu()) {
    try {
      if (!(await suggest.onComponent(interaction)) && !(await uno.onComponent(interaction)) && !(await blackjack.onComponent(interaction)) && !(await tasks.onComponent(interaction)) && !(await trade.onComponent(interaction)) && !(await group.onComponent(interaction)) && !(await serverevent.onComponent(interaction))) await play.onComponent(interaction);
    } catch (error) {
      console.error('Component failed:', error);
      const reply = { content: '❌ Something went wrong.', flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.followUp(reply).catch(() => {});
      else await interaction.reply(reply).catch(() => {});
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  let command = byName.get(interaction.commandName);
  if (command && command.resolve) {
    command = command.resolve(interaction);
    // Handlers and the jail check see the old command name (`/money loan`, not `/money`).
    if (command) interaction.commandName = command.data.name;
  }
  if (!command) return;
  serverlog.touch(interaction);
  servers.touch(interaction);

  // Discord only waits 3 seconds for a first reply. On a slow or busy host a
  // command can miss that ("Unknown interaction"), so if nothing was sent after
  // 2 seconds the bot defers (shows "thinking") and the handler's reply then edits
  // that message. A reply that was meant to be private is sent privately instead.
  const age = Date.now() - interaction.createdTimestamp;
  if (age > 1500) console.warn(`/${interaction.commandName} reached the bot ${age}ms after it was sent (slow host or network)`);
  const original = interaction.reply.bind(interaction);
  let animated = false;
  // One acknowledgement only: while a defer is still on its way to Discord, a
  // second defer or a reply would fail ("already been acknowledged").
  const originalDefer = interaction.deferReply.bind(interaction);
  let deferring = null;
  interaction.deferReply = (options) => {
    if (!deferring) {
      deferring = originalDefer(options);
      deferring.catch(() => {
        deferring = null;
      });
    }
    return deferring;
  };
  const send = async (options) => {
    if (deferring) await deferring.catch(() => {});
    if (interaction.deferred && !interaction.replied) {
      const ephemeral = options && typeof options === 'object' && options.flags && (Number(options.flags) & MessageFlags.Ephemeral) !== 0;
      if (ephemeral) {
        await interaction.deleteReply().catch(() => {});
        return interaction.followUp(options);
      }
      return interaction.editReply(options);
    }
    return original(options);
  };
  // Public results of the games get a short animation first (see core/anim.js).
  interaction.reply = async (options) => {
    const isPublic = typeof options === 'string' || !(options && options.flags && (Number(options.flags) & MessageFlags.Ephemeral) !== 0);
    const frames = !animated && !interaction.skipAnimation && isPublic && !interaction.replied ? anim.framesFor(interaction.commandName, interaction.user) : null;
    if (!frames) return send(options);
    animated = true;
    try {
      await send({ content: frames[0] });
      for (const frame of frames.slice(1)) {
        await new Promise((resolve) => setTimeout(resolve, anim.DELAY));
        await interaction.editReply({ content: frame });
      }
      await new Promise((resolve) => setTimeout(resolve, anim.DELAY));
    } catch (error) {
      // The show failed (rate limit or similar); the result still goes out below.
    }
    return interaction.replied || interaction.deferred ? interaction.editReply(options) : original(options);
  };
  const guard = setTimeout(() => {
    if (!interaction.replied && !interaction.deferred) interaction.deferReply().catch(() => {});
  }, Math.max(0, 900 - age));
  const started = Date.now();
  try {
    if (await crime.jailBlock(interaction)) return;
    await command.run(interaction);
    const bill = interaction.commandName === 'tax' ? null : taxes.review(interaction.user.id);
    if (bill && (interaction.replied || interaction.deferred)) await interaction.followUp({ content: bill, flags: MessageFlags.Ephemeral }).catch(() => {});
    if (Date.now() - started > 1500) console.warn(`/${interaction.commandName} took ${Date.now() - started}ms to answer`);
  } catch (error) {
    if (deferring) await deferring.catch(() => {});
    console.error(`/${interaction.commandName} failed:`, error);
    const reply = { content: '❌ Something went wrong.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) await interaction.followUp(reply).catch(() => {});
    else await interaction.reply(reply).catch(() => {});
  } finally {
    clearTimeout(guard);
  }
});

api.start({
  port: API_PORT,
  token: API_TOKEN,
  onLinked: async (discordId, robloxId, name) => {
    try {
      const user = await client.users.fetch(discordId);
      await user.send(`🔗 Linked to Roblox account **${name || robloxId}** (${robloxId}). Your coins and items are now shared.`);
    } catch (error) {
      // DMs may be closed; the link still worked.
    }
  },
});

// Messages from the bot's own police tick (arrests, jail release) go out as DMs.
crime.setNotifier(async (robloxId, text) => {
  const discordId = store.discordOf(robloxId);
  if (!discordId) return;
  try {
    const user = await client.users.fetch(discordId);
    await user.send(text);
  } catch (error) {
    // DMs may be closed.
  }
});

// Boosts and new mayors don't post a message each time: the #events and
// #mayor-voting boards are updated instead (social/boards.js).
events.setAnnouncer(() => boards.refresh());
require('./core/mayor').setAnnouncer(() => boards.refresh());

// Look up the car and shop item pictures in the background.
require('./core/carimages').warm(() => require('./core/gamedata').get());

// Say why when the bot does not get online (the sync API starts either way).
client.on('shardError', (error) => console.warn('Discord connection error:', error.message));
client.on('shardDisconnect', (event) => console.warn(`Disconnected from Discord (code ${event.code}).`));
client.rest.on('rateLimited', (info) => {
  if (info.timeToReset > 5000) console.warn(`Discord is rate limiting the bot: waiting ${Math.ceil(info.timeToReset / 1000)}s (${info.route}).`);
});
// Until the bot is online, show what the library is doing (never the token).
const connecting = (line) => {
  if (!client.isReady() && !/token/i.test(line)) console.log(`[connect] ${String(line).split(DISCORD_TOKEN).join('***')}`);
};
client.on('debug', connecting);
client.once('clientReady', () => client.off('debug', connecting));

// Asks Discord directly, from this machine, why a login might be stuck.
async function diagnose() {
  try {
    const response = await fetch('https://discord.com/api/v10/gateway/bot', {
      headers: { Authorization: `Bot ${DISCORD_TOKEN}`, 'User-Agent': 'DiscordBot (local-luck, 1.0)' },
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    if (response.ok) {
      const limit = JSON.parse(text).session_start_limit || {};
      console.warn(`Login check: Discord answers. Logins left today: ${limit.remaining} of ${limit.total}, resets in ${Math.ceil((limit.reset_after || 0) / 60000)} min. If logins are left, the gateway connection (websocket) is being blocked or is timing out.`);
    } else {
      console.warn(`Login check: Discord answered HTTP ${response.status}. Retry after: ${response.headers.get('retry-after') || 'not given'} s. ${text.replace(/\s+/g, ' ').slice(0, 200)}`);
    }
  } catch (error) {
    console.warn(`Login check: could not reach discord.com from this host (${(error.cause && error.cause.code) || error.message}).`);
  }
}

let waited = 0;
const slowLogin = setInterval(() => {
  if (client.isReady()) return clearInterval(slowLogin);
  console.warn('Still not logged in to Discord. Commands will not respond until "Logged in as" appears.');
  waited += 1;
  // Once after 30s, then every 10 minutes, so the check adds no real load.
  if (waited % 20 === 1) diagnose();
  return null;
}, 30000);
slowLogin.unref();

console.log('Logging in to Discord...');
client.login(DISCORD_TOKEN).catch((error) => {
  console.error('Discord login failed:', error.message);
  process.exit(1);
});
