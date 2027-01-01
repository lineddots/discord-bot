import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  FixedWindowRateLimiter,
  LinkError,
  NonceStore,
  createCodeForDiscordVerify,
  createLogger,
  errorToLog,
  getActiveBanForRobloxUser,
  redeemCodeFromRoblox,
  recordPlayerVisits,
  verifyRobloxRequest,
  type JsonLinkStore,
  type Logger,
  type PublicLink,
  type RobloxAuthResult,
} from '@linkbot/shared';
import type { ApiConfig } from './config.js';

interface RequestWithRawBody extends Request {
  rawBody?: string;
}

export interface ApiRateLimiters {
  /** Roblox -> Discord code requests, per Roblox user. */
  codeRequests: FixedWindowRateLimiter;
  /** Code submissions, per Roblox user. */
  linkAttempts: FixedWindowRateLimiter;
}

export interface CreateAppOptions {
  store: JsonLinkStore;
  config: ApiConfig;
  logger?: Logger;
  nonceStore?: NonceStore;
  rateLimiters?: ApiRateLimiters;
}

const robloxUserIdSchema = z
  .union([
    z.string().regex(/^\d{1,20}$/, 'robloxUserId must be a numeric string'),
    z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  ])
  .transform((value) => String(value));

const robloxUsernameSchema = z
  .string()
  .trim()
  .min(1, 'robloxUsername is required')
  .max(50)
  .regex(/^[A-Za-z0-9_]+$/, 'robloxUsername may only contain letters, numbers and underscores');

const createCodeSchema = z.object({
  robloxUserId: robloxUserIdSchema,
  robloxUsername: robloxUsernameSchema,
});

const linkSchema = z.object({
  code: z.string().min(1).max(64),
  robloxUserId: robloxUserIdSchema,
  robloxUsername: robloxUsernameSchema,
});

const visitsSchema = z.object({
  players: z.array(createCodeSchema).min(1).max(100),
});

const banCheckSchema = z.object({
  robloxUserId: robloxUserIdSchema,
});

function serializeLink(link: PublicLink): Record<string, unknown> {
  return { ...link, linkedAt: link.linkedAt.toISOString() };
}

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  retryAfterSeconds?: number,
): void {
  if (retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(retryAfterSeconds));
  res.status(status).json({ ok: false, error: { code, message } });
}

function authenticateRobloxRequest(req: Request, config: ApiConfig, nonceStore: NonceStore): RobloxAuthResult {
  const rawBody = (req as RequestWithRawBody).rawBody ?? '';
  return verifyRobloxRequest({
    secret: config.robloxApiSecret,
    method: req.method,
    path: req.originalUrl,
    headers: req.headers,
    body: rawBody,
    nonceStore,
    windowMs: config.signatureWindowMs,
  });
}

/**
 * Ask the Discord bot to confirm the link to the Discord user (DM + edit of the
 * original `/link` reply). A failure here never fails the link itself.
 */
async function notifyBotOfLink(config: ApiConfig, link: PublicLink, logger: Logger): Promise<void> {
  const url = `${config.botInternalUrl}/internal/notify/link`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-bot-secret': config.botInternalSecret,
      },
      body: JSON.stringify({
        discordUserId: link.discordUserId,
        discordUsername: link.discordUsername,
        robloxUserId: link.robloxUserId,
        robloxUsername: link.robloxUsername,
        linkedAt: link.linkedAt.toISOString(),
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      logger.warn('Discord bot notification was rejected', { status: response.status, discordUserId: link.discordUserId });
      return;
    }
    const result = (await response.json().catch(() => null)) as { replyEdited?: boolean; dmSent?: boolean } | null;
    logger.info('Discord bot notified', { discordUserId: link.discordUserId, replyEdited: result?.replyEdited ?? false, dmSent: result?.dmSent ?? false });
  } catch (error) {
    logger.warn('Could not reach the Discord bot for confirmation', {
      discordUserId: link.discordUserId,
      ...errorToLog(error),
    });
  }
}

/**
 * Build the Express app. The Roblox-facing API is authenticated with an
 * HMAC-SHA256 signature made with ROBLOX_API_SECRET. No OAuth is used anywhere.
 */
export function createApp(options: CreateAppOptions): express.Express {
  const { store, config } = options;
  const logger = options.logger ?? createLogger('api');
  const nonceStore = options.nonceStore ?? new NonceStore(config.signatureWindowMs * 2);
  const limiters: ApiRateLimiters = options.rateLimiters ?? {
    codeRequests: new FixedWindowRateLimiter({ windowMs: 60_000, max: 5 }),
    linkAttempts: new FixedWindowRateLimiter({ windowMs: 60_000, max: 10 }),
  };

  const app = express();
  app.disable('x-powered-by');

  // Keep the raw body so the HMAC signature can be checked over the exact bytes received.
  app.use(
    express.json({
      limit: '16kb',
      verify: (req, _res, buf) => {
        (req as RequestWithRawBody).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.use((req, res, next) => {
    const startedAt = Date.now();
    res.on('finish', () => {
      logger.info('request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true, status: 'ok' });
  });

  // Method 2, step 3-4: a Roblox game server asks for a code for one of its players.
  app.post('/api/roblox/codes', async (req, res) => {
    const auth = authenticateRobloxRequest(req, config, nonceStore);
    if (!auth.ok) {
      logger.warn('Rejected Roblox request', { route: 'codes', reason: auth.reason, ip: req.ip });
      sendError(res, 401, 'UNAUTHORIZED', 'Request authentication failed.');
      return;
    }

    const parsed = createCodeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_INPUT', 'robloxUserId and robloxUsername are required.');
      return;
    }

    const { robloxUserId, robloxUsername } = parsed.data;
    const limit = limiters.codeRequests.consume(`roblox:${robloxUserId}`);
    if (!limit.allowed) {
      logger.warn('Rate limited Roblox code request', { robloxUserId });
      sendError(res, 429, 'RATE_LIMITED', 'Too many code requests. Wait a moment and try again.', limit.retryAfterSeconds);
      return;
    }

    const created = await createCodeForDiscordVerify(store, { robloxUserId, robloxUsername });
    logger.info('Created Roblox -> Discord code', { robloxUserId });
    res.status(201).json({
      ok: true,
      code: created.code,
      expiresAt: created.expiresAt.toISOString(),
      expiresInSeconds: created.expiresInSeconds,
    });
  });

  // A Roblox game server reports which players joined. Used to check that a
  // reported player has really played the game.
  app.post('/api/roblox/visits', async (req, res) => {
    const auth = authenticateRobloxRequest(req, config, nonceStore);
    if (!auth.ok) {
      logger.warn('Rejected Roblox request', { route: 'visits', reason: auth.reason, ip: req.ip });
      sendError(res, 401, 'UNAUTHORIZED', 'Request authentication failed.');
      return;
    }

    const parsed = visitsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_INPUT', 'players must be a non-empty list of Roblox players.');
      return;
    }

    const recorded = await recordPlayerVisits(store, parsed.data.players);
    logger.info('Recorded Roblox player visits', { count: recorded });
    res.status(200).json({ ok: true, recorded });
  });

  // A Roblox game server checks if a player is banned. The game shows the ban
  // appeal option when this returns banned = true.
  app.post('/api/roblox/bans/check', async (req, res) => {
    const auth = authenticateRobloxRequest(req, config, nonceStore);
    if (!auth.ok) {
      logger.warn('Rejected Roblox request', { route: 'bans/check', reason: auth.reason, ip: req.ip });
      sendError(res, 401, 'UNAUTHORIZED', 'Request authentication failed.');
      return;
    }

    const parsed = banCheckSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_INPUT', 'robloxUserId is required.');
      return;
    }

    const ban = await getActiveBanForRobloxUser(store, parsed.data.robloxUserId);
    if (!ban) {
      res.status(200).json({ ok: true, banned: false, ban: null });
      return;
    }

    res.status(200).json({
      ok: true,
      banned: true,
      ban: { id: ban.id, reason: ban.reason, bannedAt: ban.bannedAt },
    });
  });

  // Method 1, step 6-8: a Roblox game server submits a code created by `/link`.
  app.post('/api/roblox/link', async (req, res) => {
    const auth = authenticateRobloxRequest(req, config, nonceStore);
    if (!auth.ok) {
      logger.warn('Rejected Roblox request', { route: 'link', reason: auth.reason, ip: req.ip });
      sendError(res, 401, 'UNAUTHORIZED', 'Request authentication failed.');
      return;
    }

    const parsed = linkSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_INPUT', 'code, robloxUserId and robloxUsername are required.');
      return;
    }

    const { code, robloxUserId, robloxUsername } = parsed.data;
    const limit = limiters.linkAttempts.consume(`roblox:${robloxUserId}`);
    if (!limit.allowed) {
      logger.warn('Rate limited Roblox link attempt', { robloxUserId });
      sendError(res, 429, 'RATE_LIMITED', 'Too many attempts. Wait a moment and try again.', limit.retryAfterSeconds);
      return;
    }

    const link = await redeemCodeFromRoblox(store, { code, robloxUserId, robloxUsername });
    logger.info('Linked accounts (Discord -> Roblox)', {
      discordUserId: link.discordUserId,
      robloxUserId: link.robloxUserId,
    });

    await notifyBotOfLink(config, link, logger);

    const discordLabel = link.discordUsername ? `@${link.discordUsername}` : link.discordUserId;
    res.status(200).json({
      ok: true,
      link: serializeLink(link),
      message: `Linked to Discord user ${discordLabel}.`,
    });
  });

  app.use((_req, res) => {
    sendError(res, 404, 'NOT_FOUND', 'Route not found.');
  });

  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (error instanceof LinkError) {
      if (error.retryAfterSeconds !== undefined) res.setHeader('Retry-After', String(error.retryAfterSeconds));
      logger.info('Request failed with a linking error', { path: req.path, code: error.code });
      res.status(error.httpStatus).json({ ok: false, error: error.toJSON() });
      return;
    }

    const errorType = (error as { type?: string } | null)?.type;
    if (errorType === 'entity.parse.failed') {
      sendError(res, 400, 'INVALID_INPUT', 'Request body must be valid JSON.');
      return;
    }
    if (errorType === 'entity.too.large') {
      sendError(res, 413, 'INVALID_INPUT', 'Request body is too large.');
      return;
    }

    logger.error('Unhandled API error', { path: req.path, ...errorToLog(error) });
    sendError(res, 500, 'INTERNAL_ERROR', 'Something went wrong on the server.');
  });

  return app;
}
