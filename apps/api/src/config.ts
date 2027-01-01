import 'dotenv/config';
import { z } from 'zod';
import { ROBLOX_SIGNATURE_WINDOW_MS } from '@linkbot/shared';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).optional(),
  // Hosting panels such as Pterodactyl/Wispbyte set the allocated port here.
  SERVER_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  ROBLOX_API_SECRET: z.string().min(32, 'ROBLOX_API_SECRET must be at least 32 characters'),
  BOT_INTERNAL_URL: z.string().min(1).default('http://127.0.0.1:3001'),
  BOT_INTERNAL_SECRET: z.string().min(32, 'BOT_INTERNAL_SECRET must be at least 32 characters'),
});

export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  /** Shared secret used to verify signed requests from the Roblox game server. */
  robloxApiSecret: string;
  /** Base URL of the bot's internal notification server. */
  botInternalUrl: string;
  /** Shared secret sent to the bot's internal notification server. */
  botInternalSecret: string;
  signatureWindowMs: number;
}

function normalizeHttpUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid http(s) URL.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${name} must use http or https.`);
  }
  return value.replace(/\/+$/, '');
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => `- ${issue.path.join('.') || 'env'}: ${issue.message}`).join('\n');
    throw new Error(`Invalid API configuration:\n${details}`);
  }
  const data = parsed.data;
  return {
    nodeEnv: data.NODE_ENV,
    port: data.PORT ?? data.SERVER_PORT ?? 3000,
    robloxApiSecret: data.ROBLOX_API_SECRET,
    botInternalUrl: normalizeHttpUrl(data.BOT_INTERNAL_URL, 'BOT_INTERNAL_URL'),
    botInternalSecret: data.BOT_INTERNAL_SECRET,
    signatureWindowMs: ROBLOX_SIGNATURE_WINDOW_MS,
  };
}
