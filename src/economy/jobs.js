'use strict';
// Work and careers (the script's !work, !job, !jobs, !apply, !path, !resign).
// Industries, roles, tiers, pay and chances come from the script's export
// (botdata.json). The player's career is saved in their file as `Job`, the same
// record the script uses. While they are in the Roblox server the bot sends the
// script its changes as edits (see store.js), so nothing is overwritten.

const crypto = require('crypto');
const { SlashCommandBuilder } = require('discord.js');
const store = require('../core/store');
const game = require('../core/gamedata');
const host = require('../core/host');
const events = require('../core/events');

module.exports = function register({ add, num, fail }) {
  const floor = Math.floor;
  const lastUse = new Map();

  function cooldown(userId, key, seconds, skip) {
    if (skip) return 0;
    const id = `${userId}:${key}`;
    const now = Date.now();
    const wait = (seconds || 0) * 1000 - (now - (lastUse.get(id) || 0));
    if (wait > 0) return Math.ceil(wait / 1000);
    lastUse.set(id, now);
    return 0;
  }

  const rand = () => crypto.randomInt(0, 2 ** 40) / 2 ** 40;
  const between = (low, high) => crypto.randomInt(low, high + 1);

  function config(interaction) {
    const loaded = game.get();
    if (!loaded || !loaded.Work) {
      fail(interaction, 'The job data is not available yet. Start the Roblox script with sync on, or use `!exportbot` there.');
      return null;
    }
    return loaded.Work;
  }

  // Matching, same scoring as the script: 4 exact, 3 starts with, 2 / 1 contains.
  function matchScore(query, entry) {
    let best = 0;
    const consider = (text) => {
      const t = String(text || '').toLowerCase();
      if (!t) return;
      let value = 0;
      if (t === query) value = 4;
      else if (t.startsWith(query)) value = 3;
      else if (t.length >= 3 && query.includes(t)) value = 2;
      else if (query.length >= 3 && t.includes(query)) value = 1;
      best = Math.max(best, value);
    };
    consider(entry.Key);
    consider(entry.Name);
    for (const alias of entry.Aliases || []) consider(alias);
    return best;
  }

  function lookup(list, query) {
    let best = null;
    let bestScore = 0;
    for (const entry of list) {
      const score = matchScore(query, entry);
      if (score > bestScore) {
        best = entry;
        bestScore = score;
      }
    }
    return best;
  }

  const roleList = (work) => work.RoleOrder.map((key) => work.Roles[key]);

  function findRole(work, text) {
    const query = String(text || '').trim().toLowerCase().replace(/^#/, '');
    if (!query) return null;
    if (/^\d+$/.test(query)) return work.Roles[work.RoleOrder[Number(query) - 1]] || null;
    return lookup(roleList(work), query);
  }

  function findIndustry(work, text) {
    const query = String(text || '').trim().toLowerCase();
    if (!query) return null;
    if (/^\d+$/.test(query)) return work.Industries[Number(query) - 1] || null;
    return lookup(work.Industries, query);
  }

  function findPath(role, text) {
    const query = String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!query) return null;
    if (/^\d+$/.test(query)) return role.Paths[Number(query) - 1] || null;
    return role.Paths.find((p) => p.Key.startsWith(query)) || role.Paths.find((p) => p.Key.includes(query)) || null;
  }

  // The player's job record, tidied up the way the script does on load.
  function getJob(work, data) {
    const job = data.Job && typeof data.Job === 'object' ? data.Job : { V: 2, Level: 1, Shifts: 0, Total: 0, Earned: 0 };
    data.Job = job;
    if (job.V !== 2) {
      job.V = 2;
      if ((job.Total || 0) > 0 || (job.Level || 1) > 1) job.Role = 'service';
    }
    job.Total = Number(job.Total) || 0;
    job.Earned = Number(job.Earned) || 0;
    job.Shifts = Number(job.Shifts) || 0;
    if (!job.Exp || typeof job.Exp !== 'object') job.Exp = {};
    let role = job.Role ? work.Roles[job.Role] : null;
    if (!role) {
      delete job.Role;
      delete job.Path;
      delete job.Offer;
      job.Level = 1;
      job.Shifts = 0;
      role = null;
    } else if (job.Path && !role.Paths.some((p) => p.Key === job.Path)) {
      delete job.Path;
    }
    return { job, role };
  }

  function ladder(job, role) {
    const list = job.Path ? role.Paths.find((p) => p.Key === job.Path).Tiers : role.Common;
    job.Level = Math.min(Math.max(floor(Number(job.Level) || 1), 1), list.length);
    return { tier: list[job.Level - 1], list };
  }

  const isTop = (job, role, list) => (job.Path ? job.Level >= list.length : role.Paths.length === 0 && job.Level >= list.length);

  function raiseChance(work, job, role, tier, list) {
    if (job.Offer || isTop(job, role, list)) return 0;
    const extra = job.Shifts - tier.MinShifts;
    if (extra < 0) return 0;
    return Math.min(work.MaxRaiseChance, tier.RaiseChance + extra * work.RaiseGrowth);
  }

  function hireChance(work, job, role) {
    const bonus = Math.min(work.MaxApplyBonus, (job.Exp[role.Industry] || 0) * work.ApplyBonusPerShift);
    return Math.min(Math.max(role.Chance + bonus, 0.05), 0.95);
  }

  const pathSummary = (role) => role.Paths.map((p) => `${p.Name} (up to ${p.Tiers[p.Tiers.length - 1].Name})`).join(' or ');
  const tierNames = (list) => list.map((t) => t.Name).join(' > ');

  function requirement(job, role) {
    const parts = [];
    if (job.Total < role.Need) parts.push(`needs ${role.Need} shifts`);
    if (role.Fee > 0) parts.push(`fee ${num(role.Fee)}`);
    return parts.length ? parts.join(', ') : 'open';
  }

  function me(interaction) {
    const roblox = store.robloxOf(interaction.user.id);
    return { roblox, luck: (roblox ? host.luckOf(roblox) : 0) + events.luckLevel() + require('../core/serverevents').luckFor(interaction.guildId), bypass: roblox ? host.bypassOf(roblox) : {} };
  }

  const open = (interaction, work) => {
    if (work.Enabled) return true;
    fail(interaction, '🔴 Work is closed right now.');
    return false;
  };

  const complete = (kind) => async (interaction) => {
    const loaded = game.get();
    const typed = String(interaction.options.getFocused() || '').toLowerCase();
    if (!loaded || !loaded.Work) return interaction.respond([]);
    const work = loaded.Work;
    let entries = roleList(work).map((role) => ({ name: `#${role.Number} ${role.Name} (${role.IndustryName})`, value: role.Key, text: `${role.Key} ${role.Name} ${role.IndustryName}`.toLowerCase() }));
    if (kind === 'both') entries = entries.concat(work.Industries.map((industry) => ({ name: `${industry.Emoji} ${industry.Name}`, value: industry.Key, text: `${industry.Key} ${industry.Name}`.toLowerCase() })));
    return interaction.respond(entries.filter((entry) => entry.text.includes(typed)).slice(0, 25).map(({ name, value }) => ({ name: name.slice(0, 100), value })));
  };

  // /work ------------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('work').setDescription('Do a shift and earn coins'), async (interaction) => {
    const work = config(interaction);
    if (!work || !open(interaction, work)) return null;
    const { roblox, luck, bypass } = me(interaction);
    const wait = cooldown(interaction.user.id, 'work', work.Cooldowns && work.Cooldowns.Work, bypass.Cooldowns);
    if (wait) return fail(interaction, `Please wait ${wait}s.`);

    const out = store.edit(interaction.user.id, (data) => {
      const { job, role } = getJob(work, data);
      let tier = null;
      let list = null;
      if (role) ({ tier, list } = ladder(job, role));
      const source = tier || work.OddJobs;
      let pay = between(source.Pay[0], source.Pay[1]);
      const tipped = rand() < work.TipChance;
      if (tipped) pay += floor(pay * work.TipRate + 0.5);
      pay = events.weekendBoost(pay, 'Work');
      data.Balance += pay;
      job.Total += 1;
      job.Earned += pay;
      const lines = [];
      const name = store.nameOf(roblox) || 'You';
      const tip = `${tipped ? ' (tip included)' : ''}${events.weekendTag()}`;

      if (!role) {
        const line = source.Lines[crypto.randomInt(0, source.Lines.length)];
        return { text: `${source.Emoji} ${name} ${line} | 💰 Earned: ${num(pay)}${tip} | Want a career? Try \`/career jobs\`, then \`/career apply\`` };
      }

      job.Shifts += events.shiftCredit();
      job.Exp[role.Industry] = (job.Exp[role.Industry] || 0) + 1;
      const line = tier.Lines[crypto.randomInt(0, tier.Lines.length)];
      lines.push(`💼 ${name} the ${tier.Name} ${tier.Emoji} ${line} | 💰 Earned: ${num(pay)}${tip}`);

      const chance = raiseChance(work, job, role, tier, list);
      if (chance > 0 && host.luckyRoll(luck, () => rand() < chance, (r) => (r ? 1 : 0))) {
        if (!job.Path && job.Level >= role.Common.length) {
          job.Offer = true;
          lines.push(`📈 ${name} impressed the boss and is ready for a big step up! Choose a path with \`/career path\`: ${pathSummary(role)}`);
        } else {
          job.Level += 1;
          job.Shifts = 0;
          const next = ladder(job, role);
          lines.push(`📈 ${name} got a raise! The boss promoted them to ${next.tier.Emoji} ${next.tier.Name}.${isTop(job, role, next.list) ? " That's the top job!" : ''}`);
        }
      }
      return { text: lines.join('\n') };
    });
    if (out.error) return fail(interaction, out.error);
    return interaction.reply(`${out.result.text}\nBalance: ${num(out.data.Balance)}`);
  });

  // /job -------------------------------------------------------------------------
  add(new SlashCommandBuilder().setName('job').setDescription('Your job, pay and how close a raise is'), async (interaction) => {
    const work = config(interaction);
    if (!work) return null;
    const found = store.view(interaction.user.id);
    if (found.error) return fail(interaction, found.error);
    const { job, role } = getJob(work, found.data);
    if (!role) {
      return interaction.reply({ content: `💼 You have no career yet (odd jobs pay ${num(work.OddJobs.Pay[0])} to ${num(work.OddJobs.Pay[1])}). Browse with \`/career jobs\`, then \`/career apply\`. | Earned from work: ${num(job.Earned)}`, flags: 64 });
    }
    const { tier, list } = ladder(job, role);
    const path = job.Path ? role.Paths.find((p) => p.Key === job.Path) : null;
    const parts = [`💼 ${tier.Emoji} ${tier.Name} (${role.Name}${path ? `, ${path.Name} path` : ''})`, `Pay: ${num(tier.Pay[0])} to ${num(tier.Pay[1])}`];
    if (job.Offer) parts.push('🧭 Promotion ready! Choose with `/career path`');
    else if (isTop(job, role, list)) parts.push('Top of the ladder 👑');
    else {
      const needed = tier.MinShifts - job.Shifts;
      parts.push(needed > 0 ? `Raise: ${needed} more ${needed === 1 ? 'shift' : 'shifts'} needed` : `Raise chance: ${Math.round(raiseChance(work, job, role, tier, list) * 100)}% per shift`);
    }
    parts.push(`Earned from work: ${num(job.Earned)}`);
    return interaction.reply({ content: parts.join(' | '), flags: 64 });
  });

  // /jobs ------------------------------------------------------------------------
  const jobsEntry = add(
    new SlashCommandBuilder()
      .setName('jobs')
      .setDescription('Browse industries, roles and career paths')
      .addStringOption((o) => o.setName('query').setDescription('An industry or a role (leave empty for the industries)').setAutocomplete(true)),
    async (interaction) => {
      const work = config(interaction);
      if (!work) return null;
      const query = String(interaction.options.getString('query') || '').trim();
      const found = store.view(interaction.user.id);
      const job = found.error ? { Total: 0, Exp: {} } : getJob(work, found.data).job;

      if (!query) {
        const list = work.Industries.map((industry, index) => `${index + 1} ${industry.Emoji} ${industry.Name}`);
        return interaction.reply({ content: `💼 **Industries:** ${list.join(' | ')}\nUse \`/career jobs query:<industry>\` for its roles, \`/career jobs query:<role>\` for a career path, then \`/career apply\`. \`/work\` always pays something.`, flags: 64 });
      }

      let role = query.startsWith('#') ? findRole(work, query) : null;
      const industry = !role ? findIndustry(work, query) : null;
      role = role || (!industry ? findRole(work, query) : null);

      if (industry) {
        const lines = industry.Roles.map((key) => {
          const r = work.Roles[key];
          return `#${r.Number} ${r.Emoji} ${r.Name} (${requirement(job, r)})`;
        });
        return interaction.reply({ content: `${industry.Emoji} **${industry.Name}** roles:\n${lines.join('\n')}\n\`/career apply\` takes a role name or number.`, flags: 64 });
      }
      if (role) {
        const first = role.Common[0];
        let topHigh = role.Common[role.Common.length - 1].Pay[1];
        for (const path of role.Paths) topHigh = Math.max(topHigh, path.Tiers[path.Tiers.length - 1].Pay[1]);
        const lines = [`${role.Emoji} **${role.Name}** (${role.IndustryName}): ${tierNames(role.Common)}`];
        for (const path of role.Paths) lines.push(`🧭 ${path.Name} path: ${tierNames(path.Tiers)}`);
        lines.push(`Pay per shift: ${num(first.Pay[0])} to ${num(first.Pay[1])} at the start, up to ${num(topHigh)} at the top | Hire chance about ${Math.round(hireChance(work, job, role) * 100)}% | ${requirement(job, role)}`);
        return interaction.reply({ content: lines.join('\n'), flags: 64 });
      }
      return fail(interaction, 'No industry or role called that. Use `/career jobs` to see the industries.');
    },
  );
  jobsEntry.autocomplete = complete('both');

  // /apply -----------------------------------------------------------------------
  const applyEntry = add(
    new SlashCommandBuilder()
      .setName('apply')
      .setDescription('Apply for a career')
      .addStringOption((o) => o.setName('role').setDescription('Role name or number').setRequired(true).setAutocomplete(true))
      .addBooleanOption((o) => o.setName('confirm').setDescription('Confirm leaving your current job')),
    async (interaction) => {
      const work = config(interaction);
      if (!work || !open(interaction, work)) return null;
      const { luck, bypass } = me(interaction);
      const role = findRole(work, interaction.options.getString('role'));
      if (!role) return fail(interaction, 'No role called that. Use `/career jobs` to browse.');
      const confirmed = interaction.options.getBoolean('confirm') === true;

      let wait = 0;
      const out = store.edit(interaction.user.id, (data) => {
        const { job, role: current } = getJob(work, data);
        if (current && current.Key === role.Key) return { error: `You already have that career (${role.Name}).` };
        if (job.Total < role.Need) return { error: `${role.Name} needs ${role.Need} shifts of experience and you have ${job.Total}. Keep using \`/work\`, odd jobs count too.` };
        if (data.Balance < role.Fee) return { error: `${role.Name} training costs ${num(role.Fee)} coins (paid only if you're hired). You have ${num(data.Balance)}.` };
        if (current && !confirmed) {
          const { tier } = ladder(job, current);
          return { error: `Applying for ${role.Name} means leaving your job as ${tier.Name} and starting at the bottom. Run it again with \`confirm: true\` to go ahead.` };
        }
        wait = cooldown(interaction.user.id, 'apply', work.Cooldowns && work.Cooldowns.Apply, bypass.Cooldowns);
        if (wait) return { error: `Please wait ${wait}s.` };
        const chance = hireChance(work, job, role);
        if (!host.luckyRoll(luck, () => rand() < chance, (r) => (r ? 1 : 0))) {
          return { text: `❌ You were turned down for ${role.Name} this time. Try again soon. Experience in ${role.IndustryName} helps!` };
        }
        if (role.Fee > 0) data.Balance -= role.Fee;
        job.Role = role.Key;
        delete job.Path;
        delete job.Offer;
        job.Level = 1;
        job.Shifts = 0;
        const tier = role.Common[0];
        return { text: `🎉 You got the job! You start as ${tier.Emoji} ${tier.Name} in ${role.IndustryName}.${role.Fee > 0 ? ` Training paid: ${num(role.Fee)}.` : ''} Use \`/work\` to earn, \`/career job\` to track progress.` };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(out.result.text);
    },
  );
  applyEntry.autocomplete = complete('role');

  // /path ------------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('path')
      .setDescription('Pick a specialisation when a promotion offers one')
      .addStringOption((o) => o.setName('choice').setDescription('Path name or number')),
    async (interaction) => {
      const work = config(interaction);
      if (!work) return null;
      const out = store.edit(interaction.user.id, (data) => {
        const { job, role } = getJob(work, data);
        if (!role) return { error: 'You need a career first. See `/career jobs` and `/career apply`.' };
        if (!job.Offer) {
          if (job.Path) return { text: `🧭 You're on the ${role.Paths.find((p) => p.Key === job.Path).Name} path.` };
          if (role.Paths.length === 0) return { text: '🧭 This career has a single ladder, no paths to choose.' };
          return { text: `🧭 Paths open once you reach the top of the ${role.Name} ladder (${role.Common[role.Common.length - 1].Name}). Options: ${pathSummary(role)}` };
        }
        const chosen = findPath(role, interaction.options.getString('choice'));
        if (!chosen) return { text: `${role.Paths.map((p, i) => `🧭 ${i + 1} ${p.Name}: ${tierNames(p.Tiers)}`).join('\n')}\nChoose with \`/career path choice:<name or number>\`. It can't be undone without changing jobs.` };
        job.Path = chosen.Key;
        delete job.Offer;
        job.Level = 1;
        job.Shifts = 0;
        return { text: `🧭 You chose the ${chosen.Name} path and became a ${chosen.Tiers[0].Emoji} ${chosen.Tiers[0].Name}!` };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(out.result.text);
    },
  );

  // /resign ----------------------------------------------------------------------
  add(
    new SlashCommandBuilder()
      .setName('resign')
      .setDescription('Leave your career')
      .addBooleanOption((o) => o.setName('confirm').setDescription('Set to true to really resign')),
    async (interaction) => {
      const work = config(interaction);
      if (!work) return null;
      const confirmed = interaction.options.getBoolean('confirm') === true;
      const out = store.edit(interaction.user.id, (data) => {
        const { job, role } = getJob(work, data);
        if (!role) return { error: "You don't have a career to leave." };
        if (!confirmed) return { error: `This leaves your job as ${ladder(job, role).tier.Name} and your rank is lost. Run it again with \`confirm: true\`.` };
        delete job.Role;
        delete job.Path;
        delete job.Offer;
        job.Level = 1;
        job.Shifts = 0;
        return { text: '💼 You resigned. Odd jobs are always open, or `/career apply` for a new career.' };
      });
      if (out.error) return fail(interaction, out.error);
      if (out.result.error) return fail(interaction, out.result.error);
      return interaction.reply(out.result.text);
    },
  );
};
