import { REST, Routes } from 'discord.js';
import { commands } from './commands/index.js';
import type { DeployConfig } from './config.js';

export interface RegisterResult {
  count: number;
  /** `in guild <id>` or `globally`. */
  scope: string;
}

/**
 * Registers every slash command with Discord. Called automatically when the
 * bot starts, and by `npm run bot:deploy` through `deployCommands.ts`.
 */
export async function registerCommands(config: DeployConfig): Promise<RegisterResult> {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const body = commands.map((command) => command.data.toJSON());

  const route = config.discordGuildId
    ? Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId)
    : Routes.applicationCommands(config.discordClientId);

  const result = (await rest.put(route, { body })) as unknown[];
  const scope = config.discordGuildId ? `in guild ${config.discordGuildId}` : 'globally';
  return { count: result.length, scope };
}
