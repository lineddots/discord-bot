import 'dotenv/config';
import { z } from 'zod';

const snowflake = z.string().regex(/^\d{17,20}$/, 'must be a Discord snowflake (17-20 digits)');

const discordCredsSchema = z.object({
  DISCORD_TOKEN: z.string().min(1, 'DISCORD_TOKEN is required'),
  DISCORD_CLIENT_ID: snowflake,
  // Empty string is allowed and means "register globally".
  DISCORD_GUILD_ID: z.union([snowflake, z.literal('')]).optional(),
});

const botEnvSchema = discordCredsSchema.extend({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  BOT_INTERNAL_SECRET: z.string().min(32, 'BOT_INTERNAL_SECRET must be at least 32 characters'),
  BOT_NOTIFY_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  BOT_NOTIFY_HOST: z.string().min(1).default('127.0.0.1'),
});

function formatIssues(issues: { path: PropertyKey[]; message: string }[]): string {
  return issues.map((issue) => `- ${issue.path.map(String).join('.') || 'env'}: ${issue.message}`).join('\n');
}

export interface DeployConfig {
  discordToken: string;
  discordClientId: string;
  /** When set, commands are registered in this guild for instant updates. */
  discordGuildId: string | null;
}

export interface BotConfig extends DeployConfig {
  databaseUrl: string;
  notifyHost: string;
  notifyPort: number;
  notifySecret: string;
}

function normalizeGuildId(value: string | undefined): string | null {
  return value && value.length > 0 ? value : null;
}

/** Only the Discord credentials, for `npm run bot:deploy`. */
export function loadDeployConfig(env: NodeJS.ProcessEnv = process.env): DeployConfig {
  const parsed = discordCredsSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid Discord configuration:\n${formatIssues(parsed.error.issues)}`);
  }
  return {
    discordToken: parsed.data.DISCORD_TOKEN,
    discordClientId: parsed.data.DISCORD_CLIENT_ID,
    discordGuildId: normalizeGuildId(parsed.data.DISCORD_GUILD_ID),
  };
}

/** Full bot configuration. */
export function loadBotConfig(env: NodeJS.ProcessEnv = process.env): BotConfig {
  const parsed = botEnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid bot configuration:\n${formatIssues(parsed.error.issues)}`);
  }
  const data = parsed.data;
  return {
    discordToken: data.DISCORD_TOKEN,
    discordClientId: data.DISCORD_CLIENT_ID,
    discordGuildId: normalizeGuildId(data.DISCORD_GUILD_ID),
    databaseUrl: data.DATABASE_URL,
    notifyHost: data.BOT_NOTIFY_HOST,
    notifyPort: data.BOT_NOTIFY_PORT,
    notifySecret: data.BOT_INTERNAL_SECRET,
  };
}
