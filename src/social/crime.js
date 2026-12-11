'use strict';
// Crime without the script: /crime, /rob (NPCs, the bank vault and other
// players), /security, /wanted, /jail, /bail and /escape. Wanted level, bounty,
// jail, security, levels and stats live in crime.json next to the players
// folder, the same file the script uses. Like the lottery and taxes, one side
// runs it at a time: while the script is online the bot hands these commands
// to it, while it is offline the bot runs them itself.
//
// Not ported (still /do): bounty hunters (!cop, !patrol, !track, !arrest),
// !level, !skills, !train, !class, !respec. Their results are read here, so a
// level or class earned in the script helps in Discord. NPC police arrests and
// car getaway bonuses only exist in the script. While you are away the bot only
// cools heat down, it does not arrest anyone.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const shared = require('../core/shared');
const play = require('../core/play');
const events = require('../core/events');
const cars = require('../economy/carbonus');

const FILE = path.join(store.PLAYERS_DIR, '..', 'crime.json');
const EPHEMERAL = MessageFlags.Ephemeral;
const COOLDOWNS = { rob: 45, robplayer: 90, crime: 3, security: 2, bail: 5, escape: 30, wanted: 5 };

function random() {
  return crypto.randomInt(0, 2 ** 40) / 2 ** 40;
}
const between = (pair) => pair[0] + Math.floor(random() * (pair[1] - pair[0] + 1));
const count = (value) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);

module.exports = function register({ add, num, fail, itemLabel }) {
  const used = new Map();

  function loaded(interaction) {
    const data = game.get();
    if (!data || !data.Crime) {
      fail(interaction, 'The crime data is not available yet. Run `!exportbot` in the Roblox script once.');
      return null;
    }
    return data;
  }

  function onCooldown(discordId, robloxId, key, C, mult = 1) {
    if (host.bypassOf(robloxId).Cooldowns) return 0;
    const seconds = ((C.Cooldowns && C.Cooldowns[key]) || COOLDOWNS[key] || 3) * mult;
    const id = `${discordId}:${key}`;
    const wait = seconds * 1000 - (Date.now() - (used.get(id) || 0));
    if (wait > 0) return Math.ceil(wait / 1000);
    used.set(id, Date.now());
    return 0;
  }

  // Records ---------------------------------------------------------------------
  const newTrack = () => ({ XP: 0, Level: 1, Skills: {}, Class: null });
  const blank = () => ({
    Heat: 0, Bounty: 0, JailUntil: 0, Grace: 0, Cop: false, Security: {}, Upgrades: {}, Crim: newTrack(), Hunt: newTrack(),
    Stats: { Robs: 0, Stolen: 0, Arrests: 0, Jailed: 0, Earned: 0, Tracks: 0, Bailed: 0, BailedOut: 0 },
  });

  function clean(raw, C) {
    const record = blank();
    if (!raw || typeof raw !== 'object') return record;
    record.Heat = Number.isFinite(raw.Heat) ? Math.min(C.MaxHeat, Math.max(0, raw.Heat)) : 0;
    record.Bounty = Math.min(C.MaxBounty, count(raw.Bounty));
    record.JailUntil = count(raw.JailUntil);
    record.Grace = count(raw.Grace);
    record.Cop = raw.Cop === true;
    if (raw.Security && typeof raw.Security === 'object') record.Security = { ...raw.Security };
    if (raw.Upgrades && typeof raw.Upgrades === 'object') for (const [key, value] of Object.entries(raw.Upgrades)) if (Number.isFinite(value)) record.Upgrades[key] = count(value);
    for (const field of ['Crim', 'Hunt']) {
      const t = raw[field];
      if (t && typeof t === 'object') {
        record[field] = { XP: count(t.XP), Level: Math.max(1, count(t.Level)), Skills: t.Skills && typeof t.Skills === 'object' ? { ...t.Skills } : {}, Class: t.Class || null };
      }
    }
    if (raw.Stats && typeof raw.Stats === 'object') for (const key of Object.keys(record.Stats)) record.Stats[key] = count(raw.Stats[key]);
    return record;
  }

  // Loads crime.json, cooling heat down for the time passed since the file was last touched.
  function load(C) {
    const raw = shared.readJson(FILE);
    const players = {};
    const now = Math.floor(Date.now() / 1000);
    const stamp = raw && Number.isFinite(raw.BotStamp) ? raw.BotStamp : now;
    // Only catches up gaps (bot restarts, script handoffs); the live tick handles the rest.
    let ticks = Math.floor(Math.max(0, now - stamp) / (C.TickSeconds || 20));
    if (ticks < 2) ticks = 0;
    for (const [key, entry] of Object.entries((raw && raw.Players) || {})) {
      const record = clean(entry, C);
      if (record.JailUntil <= now && ticks > 0 && record.Heat > 0) {
        record.Heat = Math.max(0, record.Heat - ticks * C.HeatDecay);
        if (record.Heat <= 0) record.Bounty = 0;
      }
      players[key] = record;
    }
    return { Version: 1, Players: players, BotStamp: ticks > 0 || !raw ? now : stamp, now };
  }

  function save(file) {
    const players = {};
    const now = file.now;
    for (const [key, r] of Object.entries(file.Players)) {
      const worth = r.Heat > 0 || r.Bounty > 0 || r.JailUntil > now || r.Cop || Object.keys(r.Security).length || Object.keys(r.Upgrades || {}).length || r.Stats.Robs > 0 || r.Stats.Arrests > 0 || r.Stats.Jailed > 0 || r.Crim.Level > 1 || r.Crim.XP > 0 || r.Hunt.Level > 1 || r.Hunt.XP > 0 || r.Stats.Bailed > 0 || r.Stats.BailedOut > 0;
      if (worth) players[key] = { ...r, Heat: Math.round(r.Heat * 100) / 100 };
    }
    shared.writeJson(FILE, { Version: 1, Players: players, BotStamp: Math.floor(Date.now() / 1000) });
  }

  const rec = (file, roblox) => {
    const key = String(roblox);
    if (!file.Players[key]) file.Players[key] = blank();
    return file.Players[key];
  };

  // Maths ---------------------------------------------------------------------
  const stars = (r, C) => (r.Heat <= 0 ? 0 : Math.min(C.MaxHeat, Math.ceil(r.Heat - 0.0001)));
  const starText = (n) => (n <= 0 ? 'clean' : '⭐'.repeat(n));
  const jailLeft = (r, file) => Math.max(0, r.JailUntil - file.now);
  const trackOf = (r, track) => (track === 'hunter' ? r.Hunt : r.Crim);
  const rank = (R, r, key, track = 'crime') => (R.Enabled ? trackOf(r, track).Skills[key] || 0 : 0);
  const level = (R, r, track = 'crime') => (R.Enabled ? trackOf(r, track).Level : 1);
  const classOf = (R, r, track = 'crime') => {
    const t = track === 'crime' ? r.Crim : r.Hunt;
    return R.Enabled && t.Class ? ((R.Classes || {})[track] || []).find((c) => c.Key === t.Class) || null : null;
  };
  // Bought upgrades (Config.Crime.Upgrades in the script): rank and definition.
  const upgDef = (key) => ((game.get() && game.get().Crime && game.get().Crime.Upgrades) || []).find((d) => d.Key === key) || {};
  const upg = (r, key) => (r.Upgrades && r.Upgrades[key]) || 0;
  const defense = (C, r) => Math.min(C.MaxDefense, Object.keys(r.Security).reduce((sum, k) => sum + ((C.Security.find((s) => s.Key === k) || {}).Defense || 0), 0)) + upg(r, 'defense') * (upgDef('defense').Defense || 0);
  const trace = (C, r) => Object.keys(r.Security).reduce((sum, k) => sum + ((C.Security.find((s) => s.Key === k) || {}).Trace || 0), 0);

  function crimeBonus(R, r, targetKey, skill) {
    const bought = upg(r, 'crime') * (upgDef('crime').Success || 0);
    if (!R.Enabled) return bought;
    const E = R.Effects;
    let bonus = (level(R, r) - 1) * R.LevelBonus + rank(R, r, 'stealth') * E.StealthSuccess + rank(R, r, skill) * E.PrimarySuccess;
    const cls = classOf(R, r);
    if (cls && cls.Favoured && cls.Favoured[targetKey]) bonus += cls.Chance;
    return Math.min(R.MaxBonus, bonus) + bought;
  }
  const lootMult = (R, r, key) => {
    const bought = upg(r, 'crime') * (upgDef('crime').Loot || 0);
    if (!R.Enabled) return 1 + bought;
    let m = 1 + bought + rank(R, r, 'fingers') * R.Effects.FingersLoot;
    const cls = classOf(R, r);
    if (cls && cls.Favoured && cls.Favoured[key]) m += cls.Loot;
    return m;
  };
  const heatMult = (R, r) => Math.max(0.4, 1 - rank(R, r, 'stealth') * R.Effects.StealthHeat);
  const itemMult = (R, r) => 1 + rank(R, r, 'hacking') * R.Effects.HackingItem;
  const fineMult = (R, r) => Math.max(0.3, 1 - rank(R, r, 'evasion') * R.Effects.EvasionFine);
  const jailMult = (R, r) => Math.max(0.3, 1 - rank(R, r, 'evasion') * R.Effects.EvasionJail);
  const sentenceMult = (R, r) => Math.max(0.4, 1 - rank(R, r, 'muscle') * R.Effects.MuscleSentence);

  function addHeat(C, r, heat, bounty) {
    r.Heat = Math.min(C.MaxHeat, r.Heat + heat);
    r.Bounty = Math.min(C.MaxBounty, r.Bounty + Math.floor(bounty));
  }

  function roll(robloxId, chance) {
    return host.luckyRoll(host.luckOf(robloxId), () => random() < chance, (won) => (won ? 1 : 0));
  }

  // Adds XP. Returns a level-up line, or ''.
  function giveXp(R, r, amount, track = 'crime') {
    amount = Math.floor(amount * events.xpMultiplier());
    const t = track === 'crime' ? r.Crim : r.Hunt;
    if (!R.Enabled || amount <= 0 || t.Level >= R.MaxLevel) return '';
    const before = t.Level;
    t.XP += amount;
    while (t.Level < R.MaxLevel && t.XP >= Math.floor(R.XpBase * t.Level ** R.XpPower)) {
      t.XP -= Math.floor(R.XpBase * t.Level ** R.XpPower);
      t.Level += 1;
    }
    if (t.Level >= R.MaxLevel) t.XP = 0;
    return t.Level > before ? `\n🆙 Reached ${track === 'crime' ? 'criminal' : 'hunter'} level ${t.Level}! +${t.Level - before} skill point(s), spend them with \`/career train\`.` : '';
  }
  const xpTag = (R, amount) => (R.Enabled && amount > 0 ? ` | ✨ +${Math.floor(amount * events.xpMultiplier())} XP` : '');

  function lockUp(R, r, file, seconds, how, raw) {
    seconds = Math.floor(seconds);
    if (!raw) seconds = Math.max(5, Math.floor(seconds * sentenceMult(R, r)));
    r.JailUntil = file.now + seconds;
    r.Heat = 0;
    r.Bounty = 0;
    r.Cop = false;
    r.Stats.Jailed += 1;
    return `\n🚔 Caught ${how} and jailed for ${shared.duration(seconds)}. \`/crimes bail\`, \`/crimes escape\` or wait it out.`;
  }

  // Common start for every command --------------------------------------------
  function start(interaction, handoff, ephemeral) {
    const data = loaded(interaction);
    if (!data) return null;
    if (!shared.standalone()) {
      play.respond(interaction, handoff, ephemeral);
      return null;
    }
    const view = store.view(interaction.user.id);
    if (view.error) {
      fail(interaction, view.error);
      return null;
    }
    const C = data.Crime;
    const file = load(C);
    return { data, C, R: C.Rpg, file, view, roblox: view.roblox, me: rec(file, view.roblox) };
  }

  function closed(interaction, C) {
    if (C.Enabled) return false;
    fail(interaction, 'Crime is turned off right now.');
    return true;
  }

  // Car notes (a breakdown) wait here until the command replies.
  const notes = new Map();
  const tell = (interaction, text, ephemeral) => {
    const note = notes.get(interaction.id) || '';
    notes.delete(interaction.id);
    const content = `${text}${note}`;
    return interaction.reply(ephemeral ? { content, flags: EPHEMERAL } : { content, allowedMentions: { parse: [] } });
  };

  // The car bonus for a crime. With use, the car wears (saved, and synced to the game).
  function carBonus(s, interaction, kind, use) {
    const D = s.data.Dealership;
    if (!D || !D.Enabled) return 0;
    if (!use) return cars.bonus(D, JSON.parse(JSON.stringify(s.view.data)), kind, false).bonus;
    const out = store.editRoblox(s.roblox, (data) => cars.bonus(D, data, kind, true)).result;
    if (out.broke) notes.set(interaction.id, `\n🔧 ${interaction.user.username}'s ${out.broke} broke down in the middle of the job! No car bonus, it needs the \`/auto mechanic\`.`);
    return out.bonus;
  }
  const nameFor = (roblox) => (roblox ? store.nameOf(roblox) : '') || String(roblox);

  // /crime ----------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('crime').setDescription('Your wanted level, bounty, defense and crime stats'), async (interaction) => {
    const s = start(interaction, 'crime', false);
    if (!s) return null;
    const { C, R, file, me } = s;
    const left = jailLeft(me, file);
    return tell(
      interaction,
      `🦹 ${interaction.user} (level ${level(R, me)}) | Wanted: ${starText(stars(me, C))} | Bounty: ${num(me.Bounty)} | Defense: ${Math.round(defense(C, me) * 100)}% | Robberies: ${me.Stats.Robs} (${num(me.Stats.Stolen)} stolen) | Arrests made: ${me.Stats.Arrests} | Times jailed: ${me.Stats.Jailed}${me.Cop ? ' | 👮 On duty' : ''}${left > 0 ? ` | 🔒 Jail: ${shared.duration(left)}` : ''}`,
      false,
    );
  });

  // /rob ------------------------------------------------------------------------
  const rob = add(
    new SlashCommandBuilder()
      .setName('rob')
      .setDescription('Rob an NPC target or another player (leave empty to list targets)')
      .addStringOption((o) => o.setName('target').setDescription('tourist, store, atm, jewelry, bank, truck').setAutocomplete(true))
      .addUserOption((o) => o.setName('player').setDescription('Rob this player instead')),
    async (interaction) => {
      const typed = interaction.options.getString('target') || '';
      const victimUser = interaction.options.getUser('player');
      let handoff = `rob ${typed}`.trim();
      if (victimUser) {
        const found = store.view(victimUser.id);
        handoff = `rob ${found.error ? victimUser.username : nameFor(found.roblox)}`;
      }
      const s = start(interaction, handoff, false);
      if (!s) return null;
      const { data, C, R, file, me, roblox } = s;
      if (closed(interaction, C)) return null;

      if (!typed && !victimUser) {
        const parts = C.Targets.map((t) => {
          if (R.Enabled && R.GateTargets && level(R, me) < t.MinLevel) return `🔒 ${t.Key} (level ${t.MinLevel})`;
          const chance = Math.min(Math.max(0.03, t.Chance + crimeBonus(R, me, t.Key, t.Skill) + carBonus(s, interaction, 'Getaway', false)), Math.max(t.Chance, R.MaxChance));
          return `${t.Emoji} ${t.Key} ${Math.round(chance * 100)}%`;
        });
        return tell(interaction, `🦹 **Targets (your odds):** ${parts.join(' | ')}\nRob one with \`/crimes rob target:<name>\`, or a player with \`/crimes rob player:@user\` (they can buy \`/crimes security\`).`, true);
      }
      if (me.Cop) return fail(interaction, "You're on duty as a bounty hunter. Use `/career do command:cop args:leave` before committing crimes.");
      if (jailLeft(me, file) > 0) return fail(interaction, `You're in jail for ${shared.duration(jailLeft(me, file))}. Try \`/crimes bail\` or \`/crimes escape\`.`);

      if (victimUser) return robPlayer(interaction, s, victimUser);

      const wanted = typed.trim().toLowerCase();
      const target = C.Targets.find((t) => t.Key === wanted || t.Key.startsWith(wanted) || t.Name.toLowerCase().startsWith(wanted));
      if (!target) return fail(interaction, 'No target matches that. See `/crimes rob`.');
      if (R.Enabled && R.GateTargets && level(R, me) < target.MinLevel) {
        return fail(interaction, `${target.Name} needs criminal level ${target.MinLevel} and you're level ${level(R, me)}. Rob easier targets first.`);
      }

      // The bank vault holds the taxes players paid.
      const tax = data.Tax;
      const vaultHeist = target.Key === 'bank' && tax && tax.Enabled === true;
      let taxFile = null;
      if (vaultHeist) {
        const raw = shared.readJson(shared.TAX);
        taxFile = { Version: 1, Vault: raw && Number.isFinite(raw.Vault) ? count(raw.Vault) : tax.Seed || 0, Players: (raw && raw.Players) || {} };
        if (taxFile.Vault < (tax.MinVault || 0)) return fail(interaction, `The bank vault is nearly empty (${num(taxFile.Vault)} coins). Come back after people pay their taxes!`);
      }
      const wait = onCooldown(interaction.user.id, roblox, 'rob', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);

      const chance = Math.min(Math.max(0.03, target.Chance + crimeBonus(R, me, target.Key, target.Skill) + carBonus(s, interaction, 'Getaway', true)), Math.max(target.Chance, R.MaxChance));
      const heat = heatMult(R, me);

      if (roll(roblox, chance)) {
        let loot = Math.floor(between(target.Loot) * lootMult(R, me, target.Key));
        if (!vaultHeist) loot = events.weekendBoost(loot, 'Work');
        if (vaultHeist) {
          const share = tax.Share ? tax.Share[0] + random() * (tax.Share[1] - tax.Share[0]) : 0;
          loot = Math.min(Math.max(loot, Math.floor(taxFile.Vault * share)), tax.MaxHeist || taxFile.Vault, taxFile.Vault);
          taxFile.Vault -= loot;
          shared.writeJson(shared.TAX, { ...(shared.readJson(shared.TAX) || {}), Version: 1, Vault: taxFile.Vault, Players: taxFile.Players });
        }
        addHeat(C, me, target.Heat * heat, target.Bounty * heat);
        me.Stats.Robs += 1;
        me.Stats.Stolen += loot;

        let itemText = '';
        let item = null;
        if (target.ItemChance > 0 && random() < target.ItemChance * itemMult(R, me)) {
          const caseKey = C.ItemCases[Math.floor(random() * C.ItemCases.length)];
          if (data.Cases && data.Cases[caseKey]) item = game.rollCaseItem(data, data.Cases[caseKey], { Rarity: target.ItemRarity });
        }
        let sold = 0;
        store.edit(interaction.user.id, (player) => {
          player.Balance = (player.Balance || 0) + loot;
          if (item) sold = store.addItems(player, [item], data.MaxInventory || 100).autoSold;
        });
        if (item) itemText = ` | 🎁 Also grabbed ${itemLabel(item)}${sold ? ' (inventory full, sold for coins)' : ''}`;
        const up = giveXp(R, me, target.Xp);
        save(file);
        return tell(
          interaction,
          `${target.Emoji} ${interaction.user} robbed the ${target.Name} and got away with ${num(loot)} coins${vaultHeist ? '' : events.weekendTag()}${itemText}${vaultHeist ? ` | 🏦 Vault left: ${num(taxFile.Vault)}` : ''}${xpTag(R, target.Xp)} | Wanted: ${starText(stars(me, C))}${up}`,
          false,
        );
      }

      const balance = s.view.data.Balance || 0;
      const fine = Math.min(balance, Math.floor(between(target.Fine) * fineMult(R, me)));
      if (fine > 0) {
        store.edit(interaction.user.id, (player) => {
          player.Balance = Math.max(0, (player.Balance || 0) - fine);
        });
        if (vaultHeist) shared.writeJson(shared.TAX, { ...(shared.readJson(shared.TAX) || {}), Version: 1, Vault: taxFile.Vault + fine, Players: taxFile.Players });
      }
      addHeat(C, me, target.Heat * 0.5 * heat, target.Bounty * 0.5 * heat);
      const consolation = Math.floor(target.Xp * R.FailXp);
      let text;
      if (random() < target.JailChance * jailMult(R, me)) {
        const jailText = lockUp(R, me, file, Math.min(C.Jail.Max, C.Jail.Base + C.Jail.PerStar * Math.max(0, Math.max(1, stars(me, C)) - 1)), `robbing the ${target.Name}`);
        text = `🚨 ${interaction.user} botched the ${target.Name} job and lost ${num(fine)} coins in fines${jailText}`;
      } else {
        text = `🚨 ${interaction.user} botched the ${target.Name} job and lost ${num(fine)} coins in fines${xpTag(R, consolation)} | Wanted: ${starText(stars(me, C))}`;
      }
      text += giveXp(R, me, consolation);
      save(file);
      return tell(interaction, text, false);
    },
  );

  async function robPlayer(interaction, s, victimUser) {
    const { C, R, file, me, roblox } = s;
    if (victimUser.bot || victimUser.id === interaction.user.id) return fail(interaction, "You can't rob yourself.");
    const P = C.Player;
    if (R.Enabled && R.GateTargets && level(R, me) < R.PlayerMinLevel) return fail(interaction, `Robbing players needs criminal level ${R.PlayerMinLevel} and you're level ${level(R, me)}. Rob some NPCs first.`);
    const victim = store.view(victimUser.id);
    if (victim.error) return fail(interaction, 'They have not linked a Roblox account.');
    if (host.robProtected(victim.roblox)) return fail(interaction, `${victimUser.username} can't be robbed.`);
    const victimRecord = rec(file, victim.roblox);
    if (jailLeft(victimRecord, file) > 0) return fail(interaction, `${victimUser.username} is in jail, nothing to steal.`);
    if (victimRecord.Grace > file.now) return fail(interaction, `${victimUser.username} was robbed recently and is protected for a while.`);
    const balance = victim.data.Balance || 0;
    if (balance < P.MinVictim) return fail(interaction, `${victimUser.username} doesn't carry enough to be worth robbing.`);
    const wait = onCooldown(interaction.user.id, roblox, 'robplayer', C);
    if (wait) return fail(interaction, `Please wait ${wait}s.`);

    const def = defense(C, victimRecord);
    const chance = Math.min(Math.max(P.BaseChance - def + crimeBonus(R, me, 'player', 'fingers') + carBonus(s, interaction, 'Getaway', true), P.MinChance), P.MaxChance);
    const heat = heatMult(R, me);

    if (roll(roblox, chance)) {
      const fraction = P.StealMin + random() * (P.StealMax - P.StealMin);
      let amount = Math.min(P.MaxSteal, Math.floor(balance * fraction * lootMult(R, me, 'player')));
      amount = Math.max(1, Math.min(amount, balance));
      store.editRoblox(victim.roblox, (data) => {
        data.Balance = Math.max(0, (data.Balance || 0) - amount);
      });
      store.edit(interaction.user.id, (data) => {
        data.Balance = (data.Balance || 0) + amount;
      });
      victimRecord.Grace = file.now + P.Grace;
      addHeat(C, me, P.Heat * heat, (P.BountyFlat + amount * P.BountyRate) * heat);
      me.Stats.Robs += 1;
      me.Stats.Stolen += amount;
      const up = giveXp(R, me, R.PlayerXp);
      save(file);
      return tell(interaction, `🦹 ${interaction.user} robbed ${victimUser} and ran off with ${num(amount)} coins!${xpTag(R, R.PlayerXp)} Wanted: ${starText(stars(me, C))} | Bounty: ${num(me.Bounty)}${up}`, false);
    }

    const fine = Math.min(s.view.data.Balance || 0, Math.floor(between(P.Fine) * fineMult(R, me)));
    const share = Math.floor(fine * P.ShareFine);
    if (fine > 0) {
      store.edit(interaction.user.id, (data) => {
        data.Balance = Math.max(0, (data.Balance || 0) - fine);
      });
    }
    if (share > 0) {
      store.editRoblox(victim.roblox, (data) => {
        data.Balance = (data.Balance || 0) + share;
      });
    }
    addHeat(C, me, P.FailHeat * heat, P.BountyFlat * 0.5 * heat);
    const caught = random() < P.JailChance * jailMult(R, me) + trace(C, victimRecord);
    const consolation = Math.floor(R.PlayerXp * R.FailXp);
    let text = `🛡️ ${interaction.user} tried to rob ${victimUser} but ${def > 0 ? 'the security stopped them!' : 'was spotted!'} Fined ${num(fine)} coins${share > 0 ? `, ${num(share)} paid to the victim` : ''}.${xpTag(R, consolation)}`;
    if (caught) text += lockUp(R, me, file, Math.min(C.Jail.Max, C.Jail.Base + C.Jail.PerStar * Math.max(0, Math.max(1, stars(me, C)) - 1)), `by ${victimUser.username}'s security`);
    text += giveXp(R, me, consolation);
    save(file);
    return tell(interaction, text, false);
  }

  rob.autocomplete = async (interaction) => {
    const data = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    if (!data || !data.Crime) return interaction.respond([]);
    return interaction.respond(data.Crime.Targets.filter((t) => t.Key.includes(typed) || t.Name.toLowerCase().includes(typed)).map((t) => ({ name: `${t.Emoji} ${t.Name}`, value: t.Key })));
  };

  // /security -------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('security')
      .setDescription('Buy protection against robbers (leave empty to list)')
      .addStringOption((o) => o.setName('buy').setDescription('Item number or name to buy')),
    async (interaction) => {
      const query = (interaction.options.getString('buy') || '').trim().toLowerCase();
      const s = start(interaction, query ? `security buy ${query}` : 'security', false);
      if (!s) return null;
      const { C, me, roblox } = s;
      const pct = (v) => `${Math.round(v * 100)}%`;
      if (!query) {
        const lines = C.Security.map((item, i) => `${i + 1}. ${item.Emoji} ${item.Name} ${me.Security[item.Key] ? 'OWNED' : num(item.Price)} (-${pct(item.Defense)})${item.Trace > 0 ? ' +trace' : ''}`);
        return tell(interaction, `🛡️ **Security**\n${lines.join('\n')}\nYour defense: ${pct(defense(C, me))} less robbery success (max ${pct(C.MaxDefense)}). Buy with \`/crimes security buy:<number>\`.`, true);
      }
      const number = Number(query);
      const item = Number.isInteger(number) ? C.Security[number - 1] : C.Security.find((entry) => entry.Key === query || entry.Key.startsWith(query) || entry.Name.toLowerCase().startsWith(query));
      if (!item) return fail(interaction, 'Item not found. See `/crimes security`.');
      if (me.Security[item.Key]) return fail(interaction, `You already own ${item.Name}.`);
      const balance = s.view.data.Balance || 0;
      if (balance < item.Price) return fail(interaction, `${item.Name} costs ${num(item.Price)} coins. You have ${num(balance)}.`);
      const wait = onCooldown(interaction.user.id, roblox, 'security', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      store.edit(interaction.user.id, (data) => {
        data.Balance = Math.max(0, (data.Balance || 0) - item.Price);
      });
      me.Security[item.Key] = true;
      save(s.file);
      return tell(interaction, `🛡️ ${interaction.user} installed ${item.Emoji} ${item.Name}! Robbers are now ${pct(defense(C, me))} less likely to succeed.`, false);
    },
  );

  // /upgrades -------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('upgrades')
      .setDescription('Buy permanent upgrades: storage, crime, hunting, protection and case opening')
      .addStringOption((o) => o.setName('buy').setDescription('Upgrade number or name to buy the next rank of')),
    async (interaction) => {
      const query = (interaction.options.getString('buy') || '').trim().toLowerCase();
      const s = start(interaction, query ? `upgrades buy ${query}` : 'upgrades', false);
      if (!s) return null;
      const { C, me, roblox } = s;
      const defs = C.Upgrades || [];
      if (defs.length === 0) return fail(interaction, 'Upgrades are not available yet. Re-export with `!exportbot` in the Roblox script.');
      if (!query) {
        const lines = defs.map((def, i) => {
          const rank = upg(me, def.Key);
          return `${i + 1}. ${def.Emoji} **${def.Name}** ${rank}/${def.Prices.length} ${rank < def.Prices.length ? `(next ${num(def.Prices[rank])})` : '(MAX)'} - ${def.Desc}`;
        });
        return tell(interaction, `⬆️ **Upgrades**\n${lines.join('\n')}\nBuy the next rank with \`/crimes upgrades buy:<number>\`. Your balance: ${num(s.view.data.Balance || 0)}.`, true);
      }
      const number = Number(query);
      const def = Number.isInteger(number) ? defs[number - 1] : defs.find((entry) => entry.Key === query || entry.Name.toLowerCase().startsWith(query));
      if (!def) return fail(interaction, 'Upgrade not found. See `/crimes upgrades`.');
      const rank = upg(me, def.Key);
      if (rank >= def.Prices.length) return fail(interaction, `${def.Name} is already at the top rank.`);
      const price = def.Prices[rank];
      const balance = s.view.data.Balance || 0;
      if (balance < price) return fail(interaction, `${def.Name} rank ${rank + 1} costs ${num(price)} coins. You have ${num(balance)}.`);
      const wait = onCooldown(interaction.user.id, roblox, 'upgrades', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      store.edit(interaction.user.id, (data) => {
        data.Balance = Math.max(0, (data.Balance || 0) - price);
      });
      me.Upgrades = me.Upgrades || {};
      me.Upgrades[def.Key] = rank + 1;
      save(s.file);
      return tell(interaction, `⬆️ ${interaction.user} upgraded ${def.Emoji} ${def.Name} to rank ${rank + 1} of ${def.Prices.length}! ${def.Desc}`, false);
    },
  );

  // /wanted ---------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('wanted').setDescription('The most wanted players and their bounties'), async (interaction) => {
    const s = start(interaction, 'wanted', false);
    if (!s) return null;
    const { C, file } = s;
    const list = Object.entries(file.Players)
      .filter(([, r]) => r.Heat > 0 && jailLeft(r, file) <= 0)
      .sort((a, b) => b[1].Bounty - a[1].Bounty)
      .slice(0, 6);
    if (list.length === 0) return tell(interaction, '📋 Nobody is wanted right now.', false);
    return tell(interaction, `📋 **Most wanted:** ${list.map(([id, r]) => `${nameFor(id)} ${starText(stars(r, C))} ${num(r.Bounty)}`).join(' | ')}`, false);
  });

  // /jail -----------------------------------------------------------------------
  add(
    new SlashCommandBuilder().setName('jail').setDescription('How long someone has left in jail').addUserOption((o) => o.setName('user').setDescription('Who (default: you)')),
    async (interaction) => {
      const other = interaction.options.getUser('user');
      let handoff = 'jail';
      if (other) {
        const found = store.view(other.id);
        handoff = `jail ${found.error ? other.username : nameFor(found.roblox)}`;
      }
      const s = start(interaction, handoff, false);
      if (!s) return null;
      const { C, file, me } = s;
      let record = me;
      if (other) {
        const found = store.view(other.id);
        if (found.error) return fail(interaction, 'They have not linked a Roblox account.');
        record = rec(file, found.roblox);
      }
      const left = jailLeft(record, file);
      const J = C.Jail;
      const who = other ? `${other}` : 'You';
      if (left <= 0) return tell(interaction, other ? `🔓 ${other} isn't in jail.` : "🔓 You're a free person. Stay out of trouble.", false);
      return tell(interaction, `🔒 ${who} ${other ? 'has' : 'have'} ${shared.duration(left)} left in jail. Bail: ${num(Math.ceil(left * J.BailPerSecond * (other ? J.OtherBailRate : 1)))} coins with \`/crimes bail\`${other ? '' : ', or try `/crimes escape`'}.`, false);
    },
  );

  // /bail -----------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('bail')
      .setDescription('Pay your way out of jail, or bail someone else out')
      .addUserOption((o) => o.setName('user').setDescription('Bail this player out (default: you)'))
      .addStringOption((o) => o.setName('amount').setDescription('Pay only part of the bail, like 500 or 1k')),
    async (interaction) => {
      const other = interaction.options.getUser('user');
      const amountText = interaction.options.getString('amount') || '';
      let handoff = `bail ${amountText}`.trim();
      if (other) {
        const found = store.view(other.id);
        handoff = `bail ${found.error ? other.username : nameFor(found.roblox)} ${amountText}`.trim();
      }
      const s = start(interaction, handoff, false);
      if (!s) return null;
      const { C, file, me, roblox } = s;
      const J = C.Jail;
      let targetRecord = me;
      const isOther = Boolean(other) && other.id !== interaction.user.id;
      if (isOther) {
        const found = store.view(other.id);
        if (found.error) return fail(interaction, 'They have not linked a Roblox account.');
        targetRecord = rec(file, found.roblox);
      }
      const left = jailLeft(targetRecord, file);
      if (left <= 0) return fail(interaction, isOther ? `${other.username} isn't in jail.` : "You're not in jail.");
      if (isOther) {
        if (!J.BailOthers) return fail(interaction, 'Bailing other players out is turned off right now.');
        if (jailLeft(me, file) > 0) return fail(interaction, "You're locked up yourself, you can't bail anyone out.");
      }
      const rate = J.BailPerSecond * (isOther ? J.OtherBailRate : 1);
      const cost = Math.ceil(left * rate);
      let pay = cost;
      if (amountText) {
        const m = amountText.toLowerCase().replace(/,/g, '').match(/^(\d+(?:\.\d+)?)([kmb])?$/);
        if (!m) return fail(interaction, 'Use an amount like `500` or `1k`.');
        const offer = Math.floor(Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1));
        if (offer < cost) {
          if (offer < J.MinPartial) return fail(interaction, `The smallest payment toward bail is ${num(J.MinPartial)} coins.`);
          pay = offer;
        }
      }
      const balance = s.view.data.Balance || 0;
      if (balance < pay) return fail(interaction, `${isOther ? `${other.username}'s bail` : 'Bail'} is ${num(pay)} coins and you have ${num(balance)}.`);
      const wait = onCooldown(interaction.user.id, roblox, 'bail', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      store.edit(interaction.user.id, (data) => {
        data.Balance = Math.max(0, (data.Balance || 0) - pay);
      });
      if (pay < cost) {
        targetRecord.JailUntil -= Math.max(1, Math.floor(pay / rate));
        save(file);
        return tell(interaction, `💸 ${interaction.user} paid ${num(pay)} coins toward ${isOther ? `${other}'s` : 'their own'} bail. ${shared.duration(jailLeft(targetRecord, file))} left in jail.`, false);
      }
      targetRecord.JailUntil = 0;
      if (isOther) {
        me.Stats.Bailed += 1;
        targetRecord.Stats.BailedOut += 1;
      }
      save(file);
      return tell(interaction, isOther ? `🔓 ${interaction.user} paid ${num(pay)} coins and bailed ${other} out of jail! What a friend.` : `🔓 ${interaction.user} paid ${num(pay)} coins bail and walked free.`, false);
    },
  );

  // /escape ---------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('escape').setDescription('Try to break out of jail (a failure adds time)'), async (interaction) => {
    const s = start(interaction, 'escape', false);
    if (!s) return null;
    const { C, R, file, me, roblox } = s;
    const J = C.Jail;
    if (jailLeft(me, file) <= 0) return fail(interaction, "You're not in jail.");
    const wait = onCooldown(interaction.user.id, roblox, 'escape', C);
    if (wait) return fail(interaction, `Please wait ${wait}s.`);
    const chance = Math.min(0.9, J.EscapeChance + rank(R, me, 'muscle') * R.Effects.MuscleEscape);
    if (roll(roblox, chance)) {
      me.JailUntil = 0;
      addHeat(C, me, J.EscapeHeat, 400);
      const up = giveXp(R, me, R.EscapeXp);
      save(file);
      return tell(interaction, `🏃 ${interaction.user} broke out of jail! They're wanted again: ${starText(stars(me, C))}${xpTag(R, R.EscapeXp)}${up}`, false);
    }
    me.JailUntil += J.EscapePenalty;
    save(file);
    return tell(interaction, `🚔 ${interaction.user}'s escape failed and ${shared.duration(J.EscapePenalty)} was added to the sentence (${shared.duration(jailLeft(me, file))} left).`, false);
  });

  // ===========================================================================
  // Bounty hunters (the police)
  // ===========================================================================
  const trails = new Map(); // hunter roblox id -> { target, progress, expires (ms) }
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const pctText = (v) => `${Math.round(v * 100)}%`;
  const waitMult = (R, r) => Math.max(0.4, 1 - rank(R, r, 'endurance', 'hunter') * R.Effects.EnduranceCooldown);
  const trailMs = (C, R, r) => C.Hunter.TrailSeconds * (1 + rank(R, r, 'endurance', 'hunter') * R.Effects.EnduranceTrail) * 1000;
  const starLevel = (R, n) => R.HunterStarLevels[Math.min(R.HunterStarLevels.length, Math.max(1, n)) - 1] || 1;
  const jailSeconds = (C, n) => Math.min(C.Jail.Max, C.Jail.Base + C.Jail.PerStar * Math.max(0, n - 1));

  function trailOn(roblox, targetRoblox) {
    const t = trails.get(String(roblox));
    return t && t.target === String(targetRoblox) && Date.now() < t.expires ? t : null;
  }

  add(
    new SlashCommandBuilder()
      .setName('cop')
      .setDescription('Become a bounty hunter, or go off duty')
      .addStringOption((o) => o.setName('action').setDescription('join or leave (default: status)').addChoices({ name: 'join', value: 'join' }, { name: 'leave', value: 'leave' })),
    async (interaction) => {
      const action = interaction.options.getString('action') || '';
      const s = start(interaction, `cop ${action}`.trim(), false);
      if (!s) return null;
      const { C, R, me, roblox } = s;
      if (closed(interaction, C)) return null;
      if (action === 'join') {
        if (me.Cop) return fail(interaction, "You're already on duty.");
        if (me.Heat > 0) return fail(interaction, "Bounty hunters can't be wanted. Lay low until your stars are gone.");
        me.Cop = true;
        save(s.file);
        return tell(interaction, `👮 ${interaction.user} is now a bounty hunter (level ${level(R, me, 'hunter')}). \`/crimes patrol\` for pay and leads, \`/crimes track\` to build a trail, then \`/crimes arrest\`. \`/crimes wanted\` shows targets.`, false);
      }
      if (action === 'leave') {
        if (!me.Cop) return fail(interaction, "You aren't on duty.");
        me.Cop = false;
        trails.delete(String(roblox));
        save(s.file);
        return tell(interaction, `👮 ${interaction.user} went off duty.`, false);
      }
      const H = C.Hunter;
      return tell(interaction, `👮 Bounty hunter: ${me.Cop ? 'ON DUTY' : 'off duty'} | Level ${level(R, me, 'hunter')} | \`/crimes cop join\` | \`/crimes patrol\` (pay ${num(H.Pay[0])} to ${num(H.Pay[1])}, may give a lead) | \`/crimes track\` then \`/crimes arrest\` | \`/career level\`, \`/career skills\`, \`/career class\` | Arrests: ${me.Stats.Arrests}`, true);
    },
  );

  add(new SlashCommandBuilder().setName('patrol').setDescription('Walk a patrol for pay, it may give a lead on a criminal'), async (interaction) => {
    const s = start(interaction, 'patrol', false);
    if (!s) return null;
    const { C, R, file, me, roblox } = s;
    const H = C.Hunter;
    if (closed(interaction, C)) return null;
    if (!me.Cop) return fail(interaction, 'Join first with `/crimes cop action:join`.');
    const wait = onCooldown(interaction.user.id, roblox, 'patrol', C);
    if (wait) return fail(interaction, `Please wait ${wait}s.`);
    const cls = classOf(R, me, 'hunter');
    const payMult = 1 + rank(R, me, 'intel', 'hunter') * R.Effects.IntelPay + ((cls && cls.Pay) || 0);
    const pay = events.weekendBoost(Math.floor(between(H.Pay) * payMult), 'Work');
    store.edit(interaction.user.id, (data) => {
      data.Balance = (data.Balance || 0) + pay;
    });
    me.Stats.Earned += pay;
    let text = `👮 ${interaction.user} walked a patrol and earned ${num(pay)} coins${events.weekendTag()}${xpTag(R, H.PatrolXp)}`;
    if (random() < H.LeadChance + rank(R, me, 'intel', 'hunter') * R.Effects.IntelLead) {
      const pool = Object.entries(file.Players).filter(([id, other]) => id !== String(roblox) && other.Heat > 0 && jailLeft(other, file) <= 0 && (!(R.Enabled && R.GateTargets) || level(R, me, 'hunter') >= starLevel(R, stars(other, C))));
      if (pool.length > 0) {
        const [id] = pool[Math.floor(random() * pool.length)];
        trails.set(String(roblox), { target: id, progress: H.LeadTrail, expires: Date.now() + trailMs(C, R, me) });
        text += ` | 🔎 Tip: ${nameFor(id)} was seen nearby! Trail ${H.LeadTrail} of ${H.FullTrail}. Follow it with \`/crimes track\`.`;
      }
    }
    text += giveXp(R, me, H.PatrolXp, 'hunter');
    save(file);
    return tell(interaction, text, false);
  });

  // Shared checks for /track and /arrest. Returns { target, targetRecord } or null after replying.
  function chase(interaction, s, targetUser) {
    const { C, R, file, me } = s;
    if (!me.Cop) return void fail(interaction, 'Only bounty hunters can do that. Join with `/crimes cop action:join`.');
    if (targetUser.bot || targetUser.id === interaction.user.id) return void fail(interaction, "You can't go after yourself.");
    const found = store.view(targetUser.id);
    if (found.error) return void fail(interaction, 'They have not linked a Roblox account.');
    const targetRecord = rec(file, found.roblox);
    if (jailLeft(targetRecord, file) > 0) return void fail(interaction, `${targetUser.username} is already behind bars.`);
    if (targetRecord.Heat <= 0) return void fail(interaction, `${targetUser.username} isn't wanted, there's no bounty to collect.`);
    const needed = starLevel(R, stars(targetRecord, C));
    if (R.Enabled && R.GateTargets && level(R, me, 'hunter') < needed) {
      return void fail(interaction, `Chasing a ${starText(stars(targetRecord, C))} target needs hunter level ${needed} and you're level ${level(R, me, 'hunter')}.`);
    }
    return { targetRoblox: found.roblox, targetRecord, targetData: found.data };
  }

  const handoffName = (user) => {
    const found = store.view(user.id);
    return found.error ? user.username : nameFor(found.roblox);
  };

  add(
    new SlashCommandBuilder().setName('track').setDescription('Follow a wanted player to build a trail (hunters)').addUserOption((o) => o.setName('user').setDescription('The wanted player').setRequired(true)),
    async (interaction) => {
      const user = interaction.options.getUser('user');
      const s = start(interaction, `track ${handoffName(user)}`, false);
      if (!s) return null;
      const { C, R, file, me, roblox } = s;
      const H = C.Hunter;
      const E = R.Effects;
      if (closed(interaction, C)) return null;
      const found = chase(interaction, s, user);
      if (!found) return null;
      const wait = onCooldown(interaction.user.id, roblox, 'track', C, waitMult(R, me));
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      const cls = classOf(R, me, 'hunter');
      const chance = clamp(
        H.TrackBase + rank(R, me, 'tracking', 'hunter') * E.TrackingChance + (level(R, me, 'hunter') - 1) * R.LevelBonus + ((cls && cls.Track) || 0) + upg(me, 'hunter') * (upgDef('hunter').Chase || 0) + carBonus(s, interaction, 'Pursuit', true) - (rank(R, found.targetRecord, 'stealth') + rank(R, found.targetRecord, 'evasion')) * E.DodgeTrack,
        H.TrackMin,
        H.TrackMax,
      );
      let lead = trailOn(roblox, found.targetRoblox);
      if (!roll(roblox, chance)) {
        if (lead) lead.progress = Math.max(0, lead.progress - H.TrackFailLoss);
        const consolation = Math.floor(H.TrackXp * R.FailXp);
        const up = giveXp(R, me, consolation, 'hunter');
        save(file);
        return tell(interaction, `🌫️ ${interaction.user} lost the scent of ${user}.${lead ? ` Trail ${lead.progress} of ${H.FullTrail}.` : ''}${xpTag(R, consolation)}${up}`, false);
      }
      if (!lead) {
        lead = { target: String(found.targetRoblox), progress: 0, expires: 0 };
        trails.set(String(roblox), lead);
      }
      const gain = Math.floor(between(H.TrackGain) * (1 + rank(R, me, 'tracking', 'hunter') * E.TrackingGain));
      lead.progress = Math.min(H.FullTrail, lead.progress + gain);
      lead.expires = Date.now() + trailMs(C, R, me);
      me.Stats.Tracks += 1;
      const up = giveXp(R, me, H.TrackXp, 'hunter');
      save(file);
      return tell(interaction, `🔎 ${interaction.user} is closing in on ${user}! Trail ${lead.progress} of ${H.FullTrail}${lead.progress >= H.ArrestTrail ? ', ready to `/crimes arrest`.' : ', keep tracking.'}${xpTag(R, H.TrackXp)}${up}`, false);
    },
  );

  add(
    new SlashCommandBuilder().setName('arrest').setDescription('With a solid trail, try to arrest a wanted player for the bounty').addUserOption((o) => o.setName('user').setDescription('The wanted player').setRequired(true)),
    async (interaction) => {
      const user = interaction.options.getUser('user');
      const s = start(interaction, `arrest ${handoffName(user)}`, false);
      if (!s) return null;
      const { C, R, file, me, roblox } = s;
      const H = C.Hunter;
      const E = R.Effects;
      if (closed(interaction, C)) return null;
      const found = chase(interaction, s, user);
      if (!found) return null;
      const lead = trailOn(roblox, found.targetRoblox);
      if (!lead || lead.progress < H.ArrestTrail) return fail(interaction, `You don't have a solid trail on ${user.username} yet (${lead ? lead.progress : 0} of ${H.ArrestTrail} needed). Use \`/crimes track\` first.`);
      const wait = onCooldown(interaction.user.id, roblox, 'arrest', C, waitMult(R, me));
      if (wait) return fail(interaction, `Please wait ${wait}s.`);

      const { targetRecord } = found;
      const starCount = stars(targetRecord, C);
      const cls = classOf(R, me, 'hunter');
      const trailShare = (lead.progress - H.ArrestTrail) / Math.max(1, H.FullTrail - H.ArrestTrail);
      const chance = clamp(
        H.ArrestBase + H.ArrestPerStar * starCount + trailShare * H.TrailBonus + rank(R, me, 'cuffs', 'hunter') * E.CuffsArrest + (level(R, me, 'hunter') - 1) * R.LevelBonus + ((cls && cls.Arrest) || 0) + upg(me, 'hunter') * (upgDef('hunter').Chase || 0) + carBonus(s, interaction, 'Pursuit', true) - (rank(R, targetRecord, 'stealth') + rank(R, targetRecord, 'evasion')) * E.DodgeArrest,
        H.ArrestMin,
        H.ArrestMax,
      );
      const xp = H.ArrestXp + H.ArrestXpPerStar * starCount;
      if (!roll(roblox, chance)) {
        lead.progress = Math.max(0, lead.progress - H.ArrestFailLoss);
        const consolation = Math.floor(xp * R.FailXp);
        const up = giveXp(R, me, consolation, 'hunter');
        save(file);
        return tell(interaction, `🏃 ${user} slipped away from ${interaction.user}! (${pctText(chance)} chance) Trail drops to ${lead.progress} of ${H.FullTrail}.${xpTag(R, consolation)}${up}`, false);
      }
      const broker = 1 + rank(R, me, 'broker', 'hunter') * E.BrokerReward + ((cls && cls.Reward) || 0) + upg(me, 'hunter') * (upgDef('hunter').Reward || 0);
      const reward = Math.floor(Math.min(H.MaxReward, Math.max(H.MinReward, targetRecord.Bounty)) * broker);
      const fine = Math.min(found.targetData.Balance || 0, Math.floor(reward * H.FineRate));
      if (fine > 0) {
        store.editRoblox(found.targetRoblox, (data) => {
          data.Balance = Math.max(0, (data.Balance || 0) - fine);
        });
      }
      store.edit(interaction.user.id, (data) => {
        data.Balance = (data.Balance || 0) + reward;
      });
      me.Stats.Arrests += 1;
      me.Stats.Earned += reward;
      trails.delete(String(roblox));
      const jailText = lockUp(R, targetRecord, file, jailSeconds(C, starCount), `arrested by ${interaction.user.username}`);
      const up = giveXp(R, me, xp, 'hunter');
      save(file);
      return tell(interaction, `👮 ${interaction.user} arrested ${user} and collected a ${num(reward)} coin bounty!${xpTag(R, xp)}${jailText}${up}`, false);
    },
  );

  // ===========================================================================
  // Levels, skills, classes
  // ===========================================================================
  const TRACKS = {
    crime: { label: 'Criminal', emoji: '🦹' },
    hunter: { label: 'Hunter', emoji: '👮' },
  };
  const spent = (t) => Object.values(t.Skills).reduce((sum, n) => sum + n, 0);
  const pointsLeft = (t) => Math.max(0, t.Level - 1 - spent(t));
  const xpNeeded = (R, level_) => Math.floor(R.XpBase * level_ ** R.XpPower);

  function trackWord(word) {
    const w = String(word || '').trim().toLowerCase();
    if (['crime', 'criminal', 'thief', 'robber'].includes(w)) return 'crime';
    if (['hunter', 'cop', 'cops', 'police'].includes(w)) return 'hunter';
    return null;
  }

  function findSkill(R, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return null;
    for (const track of ['crime', 'hunter']) {
      for (const skill of (R.Skills || {})[track] || []) {
        if (skill.Key === q || skill.Key.startsWith(q) || skill.Name.toLowerCase().startsWith(q)) return { track, skill };
      }
    }
    return null;
  }

  function describe(R, r, track) {
    const t = trackOf(r, track);
    const info = TRACKS[track];
    const cls = classOf(R, r, track);
    const progress = t.Level >= R.MaxLevel ? 'MAX' : `${num(t.XP)}/${num(xpNeeded(R, t.Level))} XP`;
    const points = pointsLeft(t);
    return `${info.emoji} ${info.label} level ${t.Level} (${progress})${cls ? ` ${cls.Emoji} ${cls.Name}` : ''}${points > 0 ? `, ${points} skill point${points === 1 ? '' : 's'} to spend` : ''}`;
  }

  function rpgOff(interaction, R) {
    if (R.Enabled) return false;
    fail(interaction, 'Crime levels are turned off right now.');
    return true;
  }

  add(
    new SlashCommandBuilder().setName('level').setDescription('Criminal and hunter level, XP and skill points').addUserOption((o) => o.setName('user').setDescription('Whose (default: you)')),
    async (interaction) => {
      const other = interaction.options.getUser('user');
      const s = start(interaction, `level ${other ? handoffName(other) : ''}`.trim(), false);
      if (!s) return null;
      const { C, R, file, me, roblox } = s;
      if (rpgOff(interaction, R)) return null;
      const wait = onCooldown(interaction.user.id, roblox, 'level', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      let record = me;
      if (other) {
        const found = store.view(other.id);
        if (found.error) return fail(interaction, 'They have not linked a Roblox account.');
        record = rec(file, found.roblox);
      }
      return tell(interaction, `🎖️ ${other || interaction.user} | ${describe(R, record, 'crime')} | ${describe(R, record, 'hunter')}${other ? '' : `\nSpend points with \`/career train\`, see them with \`/career skills\`. Pick a class with \`/career class\` at level ${R.ClassLevel}.`}`, false);
    },
  );

  add(
    new SlashCommandBuilder()
      .setName('skills')
      .setDescription('Your criminal or hunter skills')
      .addStringOption((o) => o.setName('which').setDescription('crime, hunter, or the name of a skill to read about')),
    async (interaction) => {
      const first = interaction.options.getString('which') || '';
      const s = start(interaction, `skills ${first}`.trim(), true);
      if (!s) return null;
      const { C, R, me, roblox } = s;
      if (rpgOff(interaction, R)) return null;
      const wait = onCooldown(interaction.user.id, roblox, 'skills', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      let track = trackWord(first);
      if (!track && first) {
        const hit = findSkill(R, first);
        if (hit) {
          const rankNow = trackOf(me, hit.track).Skills[hit.skill.Key] || 0;
          return tell(interaction, `${hit.skill.Emoji} **${hit.skill.Name}** (${TRACKS[hit.track].label.toLowerCase()} skill, rank ${rankNow} of ${R.MaxRank}): ${hit.skill.Desc}`, true);
        }
      }
      track = track || (me.Cop ? 'hunter' : 'crime');
      const t = trackOf(me, track);
      const lines = R.Skills[track].map((skill) => `${skill.Emoji} ${skill.Name} ${t.Skills[skill.Key] || 0}/${R.MaxRank}`);
      return tell(interaction, `${TRACKS[track].emoji} **${TRACKS[track].label} skills:** ${lines.join(' | ')}\nSkill points: ${pointsLeft(t)}. \`/career train\` spends them, \`/career skills which:<skill>\` explains one, \`/career skills which:${track === 'crime' ? 'hunter' : 'crime'}\` shows the other role.`, true);
    },
  );

  const skillChoices = (R) => [...((R.Skills || {}).crime || []), ...((R.Skills || {}).hunter || [])];

  const train = add(
    new SlashCommandBuilder()
      .setName('train')
      .setDescription('Spend skill points on a skill')
      .addStringOption((o) => o.setName('skill').setDescription('Which skill').setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName('ranks').setDescription('How many ranks (default 1)').setMinValue(1).setMaxValue(25)),
    async (interaction) => {
      const query = interaction.options.getString('skill');
      const ranks = interaction.options.getInteger('ranks');
      const s = start(interaction, `train ${query} ${ranks || ''}`.trim(), false);
      if (!s) return null;
      const { C, R, me, roblox } = s;
      if (rpgOff(interaction, R)) return null;
      const hit = findSkill(R, query);
      if (!hit) return fail(interaction, 'Unknown skill. See `/career skills`.');
      const t = trackOf(me, hit.track);
      const current = t.Skills[hit.skill.Key] || 0;
      const free = pointsLeft(t);
      if (current >= R.MaxRank) return fail(interaction, `${hit.skill.Name} is already at the top rank.`);
      if (free <= 0) return fail(interaction, `No skill points left. You earn one for every ${TRACKS[hit.track].label.toLowerCase()} level.`);
      const amount = Math.min(Math.max(1, ranks || 1), R.MaxRank - current, free);
      const wait = onCooldown(interaction.user.id, roblox, 'train', C);
      if (wait) return fail(interaction, `Please wait ${wait}s.`);
      t.Skills[hit.skill.Key] = current + amount;
      save(s.file);
      return tell(interaction, `${hit.skill.Emoji} ${interaction.user} trained ${hit.skill.Name} to rank ${current + amount} of ${R.MaxRank}! (${free - amount} point${free - amount === 1 ? '' : 's'} left)`, false);
    },
  );
  train.autocomplete = async (interaction) => {
    const data = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    if (!data || !data.Crime) return interaction.respond([]);
    return interaction.respond(skillChoices(data.Crime.Rpg).filter((skill) => skill.Key.includes(typed) || skill.Name.toLowerCase().includes(typed)).map((skill) => ({ name: `${skill.Emoji} ${skill.Name}`, value: skill.Key })));
  };

  add(
    new SlashCommandBuilder()
      .setName('class')
      .setDescription('Pick a class at level 5 (leave the name empty to list them)')
      .addStringOption((o) => o.setName('role').setDescription('crime or hunter (default: your current role)').addChoices({ name: 'crime', value: 'crime' }, { name: 'hunter', value: 'hunter' }))
      .addStringOption((o) => o.setName('name').setDescription('Class name'))
      .addBooleanOption((o) => o.setName('confirm').setDescription('Confirm paying to change class')),
    async (interaction) => {
      const roleOpt = interaction.options.getString('role') || '';
      const name = interaction.options.getString('name') || '';
      const confirmed = interaction.options.getBoolean('confirm') === true;
      const s = start(interaction, `class ${roleOpt === 'hunter' ? 'hunter ' : ''}${name}${confirmed ? ' confirm' : ''}`.trim(), false);
      if (!s) return null;
      const { R, me } = s;
      if (rpgOff(interaction, R)) return null;
      const track = roleOpt || (me.Cop ? 'hunter' : 'crime');
      const t = trackOf(me, track);
      const label = TRACKS[track].label;
      if (t.Level < R.ClassLevel) return fail(interaction, `${label} classes unlock at ${label.toLowerCase()} level ${R.ClassLevel} (you're level ${t.Level}).`);
      const q = name.trim().toLowerCase();
      const classes = R.Classes[track];
      const chosen = q ? classes.find((c) => c.Key === q || c.Key.startsWith(q) || c.Name.toLowerCase().startsWith(q)) : null;
      if (!chosen) {
        const lines = classes.map((c) => `${c.Emoji} **${c.Name}**: ${c.Desc}`);
        const current = t.Class && classes.find((c) => c.Key === t.Class);
        return tell(interaction, `${lines.join('\n')}\n${current ? `Your class: ${current.Name}. Changing costs ${num(R.ClassChangeCost)} coins and needs \`confirm:true\`.` : 'You have no class yet. The first choice is free.'}`, true);
      }
      if (t.Class === chosen.Key) return fail(interaction, `You're already a ${chosen.Name}.`);
      if (t.Class) {
        if (!confirmed) return fail(interaction, `Switching to ${chosen.Name} costs ${num(R.ClassChangeCost)} coins. Run the command again with \`confirm:true\`.`);
        if ((s.view.data.Balance || 0) < R.ClassChangeCost) return fail(interaction, `You need ${num(R.ClassChangeCost)} coins to change class.`);
        store.edit(interaction.user.id, (data) => {
          data.Balance = Math.max(0, (data.Balance || 0) - R.ClassChangeCost);
        });
      }
      t.Class = chosen.Key;
      save(s.file);
      return tell(interaction, `🎓 ${interaction.user} is now a ${chosen.Emoji} ${chosen.Name}! ${chosen.Desc}`, false);
    },
  );

  add(
    new SlashCommandBuilder()
      .setName('respec')
      .setDescription('Refund your skill points for a fee')
      .addStringOption((o) => o.setName('role').setDescription('crime or hunter').addChoices({ name: 'crime', value: 'crime' }, { name: 'hunter', value: 'hunter' }))
      .addBooleanOption((o) => o.setName('confirm').setDescription('Confirm the payment')),
    async (interaction) => {
      const roleOpt = interaction.options.getString('role') || '';
      const confirmed = interaction.options.getBoolean('confirm') === true;
      const s = start(interaction, `respec ${roleOpt} ${confirmed ? 'confirm' : ''}`.trim(), false);
      if (!s) return null;
      const { R, me } = s;
      if (rpgOff(interaction, R)) return null;
      const track = roleOpt || (me.Cop ? 'hunter' : 'crime');
      const t = trackOf(me, track);
      const cost = R.ResetCost + R.ResetPerLevel * t.Level;
      if (spent(t) <= 0) return fail(interaction, `You haven't spent any ${TRACKS[track].label.toLowerCase()} skill points.`);
      if (!confirmed) return fail(interaction, `Respeccing your ${TRACKS[track].label.toLowerCase()} skills costs ${num(cost)} coins and refunds every point. Run it again with \`confirm:true\`.`);
      if ((s.view.data.Balance || 0) < cost) return fail(interaction, `A respec costs ${num(cost)} coins and you have ${num(s.view.data.Balance || 0)}.`);
      store.edit(interaction.user.id, (data) => {
        data.Balance = Math.max(0, (data.Balance || 0) - cost);
      });
      t.Skills = {};
      save(s.file);
      return tell(interaction, `💪 ${interaction.user} reset their ${TRACKS[track].label.toLowerCase()} skills for ${num(cost)} coins. Spend the points with \`/career train\`.`, false);
    },
  );

  // ===========================================================================
  // NPC police and jail release while the script is offline
  // ===========================================================================
  // For group features (/heist): runs fn with one player's crime record while the
  // bot owns crime.json (script offline) and saves it. Returns false otherwise.
  module.exports.withRecord = (robloxId, fn) => {
    const data = game.get();
    if (!robloxId || !data || !data.Crime || !shared.standalone()) return false;
    const C = data.Crime;
    const file = load(C);
    const r = rec(file, robloxId);
    fn({
      record: r,
      addHeat: (heat, bounty) => addHeat(C, r, heat, bounty),
      lockUp: (seconds, how) => lockUp(C.Rpg, r, file, seconds, how),
      jailTime: (n) => jailSeconds(C, n),
      stars: () => stars(r, C),
      jailed: () => jailLeft(r, file) > 0,
    });
    save(file);
    return true;
  };

  let notifier = null;
  module.exports.setNotifier = (fn) => {
    notifier = fn;
  };

  // Heat floor of a player's driven car, read from their file only when it changed.
  const floorCache = new Map();
  function heatFloorOf(id, D) {
    const file = path.join(store.PLAYERS_DIR, `${id}.json`);
    let mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch (error) {
      return 0;
    }
    const cached = floorCache.get(String(id));
    if (cached && cached.mtime === mtime) return cached.floor;
    const data = store.readPlayer(id);
    const floor = data ? cars.heatFloor(D, data) : 0;
    floorCache.set(String(id), { mtime, floor });
    return floor;
  }

  // Upgrades that raise a limit (read from crime.json): Storage adds inventory
  // slots, Case Opener adds cases per open.
  const raised = (key, field) => (discordId, base) => {
    try {
      const roblox = store.robloxOf(discordId);
      const def = ((game.get() || {}).Crime || {}).Upgrades;
      const upgrade = def && def.find((d) => d.Key === key);
      if (!roblox || !upgrade) return base;
      const raw = shared.readJson(FILE);
      const record = raw && raw.Players && raw.Players[String(roblox)];
      const rank = record && record.Upgrades && Number(record.Upgrades[key]);
      return base + (Number.isFinite(rank) ? rank : 0) * (upgrade[field] || 0);
    } catch (error) {
      return base;
    }
  };
  store.setCapProvider(raised('storage', 'Slots'));
  store.setMultiCapProvider(raised('cases', 'Opens'));

  // Jail locks the other commands, like the script's JailBlock. Returns true
  // (after replying) when the player is in jail and the command is not one of
  // the allowed ones. Called for every slash command from index.js.
  const JAIL_OK = new Set([
    'link', 'unlink', 'bal', 'top', 'inv', 'crime', 'wanted', 'jail', 'bail', 'escape', 'security', 'upgrades', 'cop', 'level', 'skills', 'train', 'class', 'respec', 'job', 'jobs', 'admin', 'host', 'rig',
  ]);
  module.exports.jailBlock = async (interaction) => {
    if (JAIL_OK.has(interaction.commandName)) return false;
    const data = game.get();
    if (!data || !data.Crime || !data.Crime.Enabled) return false;
    const roblox = store.robloxOf(interaction.user.id);
    if (!roblox) return false;
    const raw = shared.readJson(FILE);
    const entry = raw && raw.Players && raw.Players[String(roblox)];
    const left = entry ? Math.max(0, count(entry.JailUntil) - Math.floor(Date.now() / 1000)) : 0;
    if (left <= 0) return false;
    await interaction.reply({ content: `🔒 You're in jail for ${shared.duration(left)}. Use \`/crimes bail\`, \`/crimes escape\` or \`/crimes jail\`.`, flags: EPHEMERAL });
    return true;
  };

  function policeTick() {
    const data = game.get();
    if (!data || !data.Crime || !data.Crime.Enabled || !shared.standalone()) return;
    const C = data.Crime;
    const N = C.NpcPolice;
    const R = C.Rpg;
    const file = load(C);
    // Driving a car with illegal mods keeps a wanted level on you.
    const floors = new Map();
    let changed = false;
    const D = data.Dealership;
    if (D && D.Enabled) {
      for (const id of store.allPlayerIds()) {
        const floor = heatFloorOf(id, D);
        if (floor <= 0) continue;
        floors.set(String(id), floor);
        const record = rec(file, id);
        if (record.JailUntil === 0 && !record.Cop) {
          record.Heat = Math.min(C.MaxHeat, Math.max(record.Heat, floor));
          record.Bounty = Math.max(record.Bounty, Math.floor(floor * (D.BountyPerStar || 0)));
          changed = true;
        }
      }
    }
    const cops = Object.values(file.Players).filter((r) => r.Cop && jailLeft(r, file) <= 0).length;
    const discount = Math.min(N.MaxDiscount, cops * N.CopDiscount);
    for (const [id, record] of Object.entries(file.Players)) {
      const floor = floors.get(id) || 0;
      if (record.JailUntil > 0 && record.JailUntil <= file.now) {
        record.JailUntil = 0;
        changed = true;
        if (notifier) notifier(id, '🔓 You were released from jail. Stay out of trouble!');
      } else if (record.JailUntil === 0 && record.Heat > 0) {
        changed = true;
        record.Heat = Math.max(floor, record.Heat - C.HeatDecay);
        if (record.Heat <= 0) {
          record.Heat = 0;
          record.Bounty = 0;
        } else if (record.Heat > (C.GraceHeat || 0)) {
          const starCount = stars(record, C);
          const police = Math.max(0.4, 1 - rank(R, record, 'evasion') * R.Effects.EvasionPolice);
          if (random() < N.Chance * starCount * (1 - discount) * police) {
            const view = store.readPlayer(id);
            const balance = (view && view.Balance) || 0;
            const fine = Math.min(balance, Math.floor(record.Bounty * N.FineRate + N.FinePerStar * starCount));
            if (fine > 0) {
              store.editRoblox(id, (d) => {
                d.Balance = Math.max(0, (d.Balance || 0) - fine);
              });
            }
            const text = lockUp(R, record, file, jailSeconds(C, starCount), `by the police (fined ${num(fine)})`);
            if (notifier) notifier(id, `🚔 ${text.trim().replace(/^Caught/, 'You were caught')}`);
          }
        }
      }
    }
    if (changed) save(file);
  }

  setInterval(() => {
    try {
      policeTick();
    } catch (error) {
      console.error('Police tick failed:', error);
    }
  }, 20 * 1000).unref();
};
