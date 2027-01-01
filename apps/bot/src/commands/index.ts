import * as appeal from './appeal.js';
import * as ban from './ban.js';
import * as link from './link.js';
import * as linkstatus from './linkstatus.js';
import * as report from './report.js';
import * as roblox from './roblox.js';
import * as supportPanel from './supportPanel.js';
import * as unban from './unban.js';
import * as unlink from './unlink.js';
import * as verify from './verify.js';
import * as whois from './whois.js';

/**
 * Every slash command the bot supports. `deployCommands.ts` registers these
 * definitions with Discord, and `index.ts` routes interactions to `execute`.
 */
export const commands = [link, verify, unlink, whois, roblox, linkstatus, report, appeal, ban, unban, supportPanel];

export type BotCommand = (typeof commands)[number];

export const commandMap = new Map<string, BotCommand>(commands.map((command) => [command.data.name, command]));
