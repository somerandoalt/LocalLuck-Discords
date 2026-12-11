'use strict';
// Folds many slash commands into a few, so the bot stays far below Discord's
// limit of 100 global commands. A group such as `money` holds the old commands
// `bank`, `loan`, `stock`... as subcommands (`/money loan`). Each old command's
// options, autocomplete and handler are reused unchanged: before a handler runs,
// `resolve` finds the old command and sets `interaction.commandName` back to its
// old name, so code that looks at the name (the jail check) keeps working.
//
// A member that already has subcommands (`rig`, `host`) becomes a subcommand
// group (`/admin rig ...`), unless it is the group's `primary`: then its own
// subcommands are placed directly in the group (`/admin give-coins ...`).
//
// To add a feature later: register it with `add(...)` like any command and list
// its name in a group in GROUPS (src/commands.js). A command that is not in any
// group stays a normal top-level command.

const SUB = 1;
const GROUP = 2;
const LIMIT = 8000; // Discord: characters in a command's names, descriptions and choices

function size(option) {
  let total = String(option.name || '').length + String(option.description || '').length;
  for (const choice of option.choices || []) total += String(choice.name).length + String(choice.value).length;
  for (const child of option.options || []) total += size(child);
  return total;
}

function fold(commands, groups) {
  const byName = new Map(commands.map((entry) => [entry.data.name, entry]));
  const taken = new Set();
  const out = [];

  for (const [groupName, spec] of Object.entries(groups)) {
    const options = [];
    const routes = new Map();
    const route = (key, entry) => {
      if (routes.has(key)) throw new Error(`/${groupName}: "${key}" is used twice`);
      routes.set(key, entry);
    };

    for (const memberName of spec.members) {
      const entry = byName.get(memberName);
      if (!entry) throw new Error(`/${groupName}: no command named "${memberName}"`);
      if (taken.has(memberName)) throw new Error(`"${memberName}" is in two groups`);
      taken.add(memberName);
      const json = entry.data.toJSON();
      const children = json.options || [];
      const hasSubs = children.some((option) => option.type === SUB || option.type === GROUP);
      if (hasSubs && children.some((option) => option.type === GROUP)) throw new Error(`/${memberName} has subcommand groups and can't be folded`);
      if (hasSubs && spec.primary === memberName) {
        for (const child of children) {
          options.push(child);
          route(child.name, entry);
        }
      } else if (hasSubs) {
        options.push({ type: GROUP, name: memberName, description: json.description, options: children });
        route(memberName, entry);
      } else {
        options.push({ type: SUB, name: memberName, description: json.description, options: children });
        route(memberName, entry);
      }
    }

    const json = { name: groupName, description: spec.description, options };
    const total = size(json);
    if (total > LIMIT - 500) throw new Error(`/${groupName} is ${total} characters; Discord allows ${LIMIT}. Split it into two groups.`);
    if (options.length > 25) throw new Error(`/${groupName} has ${options.length} subcommands; Discord allows 25. Split it into two groups.`);

    const resolve = (interaction) => {
      const group = interaction.options.getSubcommandGroup(false);
      const sub = interaction.options.getSubcommand(false);
      return routes.get(group || sub) || null;
    };
    out.push({ data: { name: groupName, toJSON: () => json }, run: null, resolve, size: total });
  }

  for (const entry of commands) if (!taken.has(entry.data.name)) out.push(entry);
  return out;
}

module.exports = { fold };
