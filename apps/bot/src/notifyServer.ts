import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { errorToLog, type Logger } from '@linkbot/shared';
import { deliverLinkNotification, type LinkNotification, type NotifyClient } from './notifications.js';
import type { PendingLinkStore } from './pendingLinks.js';

export const NOTIFY_PATH = '/internal/notify/link';
export const MAX_NOTIFY_BODY_BYTES = 16 * 1024;

const notificationSchema = z.object({
  discordUserId: z.string().regex(/^\d{1,32}$/),
  discordUsername: z.string().max(100).nullable().optional(),
  robloxUserId: z.string().regex(/^\d{1,32}$/),
  robloxUsername: z.string().min(1).max(100),
  linkedAt: z.string().optional(),
});

export interface NotifyServerOptions {
  host: string;
  port: number;
  /** Must match BOT_INTERNAL_SECRET on the API. */
  secret: string;
  client: NotifyClient;
  pending: PendingLinkStore;
  logger: Logger;
}

export interface NotifyServer {
  server: Server;
  host: string;
  port: number;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  if (res.headersSent) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

/** Compare secrets in constant time. Hashing first allows different lengths. */
function secretsMatch(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;

    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(Object.assign(new Error('Request body is too large.'), { code: 'BODY_TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => {
      if (!tooLarge) reject(error);
    });
  });
}

async function handleRequest(req: IncomingMessage, res: ServerResponse, options: NotifyServerOptions): Promise<void> {
  const path = (req.url ?? '').split('?')[0];
  if (req.method !== 'POST' || path !== NOTIFY_PATH) {
    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Not found.' } });
    return;
  }

  const providedSecret = typeof req.headers['x-bot-secret'] === 'string' ? req.headers['x-bot-secret'] : undefined;
  if (!secretsMatch(options.secret, providedSecret)) {
    options.logger.warn('Rejected internal notification: bad secret', { ip: req.socket.remoteAddress });
    sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Invalid notification secret.' } });
    return;
  }

  let rawBody: string;
  try {
    rawBody = await readBody(req, MAX_NOTIFY_BODY_BYTES);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'BODY_TOO_LARGE') {
      sendJson(res, 413, { ok: false, error: { code: 'INVALID_INPUT', message: 'Request body is too large.' } });
      req.resume();
    } else {
      sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'Could not read the request body.' } });
    }
    return;
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'Request body must be valid JSON.' } });
    return;
  }

  const parsed = notificationSchema.safeParse(json);
  if (!parsed.success) {
    sendJson(res, 400, { ok: false, error: { code: 'INVALID_INPUT', message: 'Invalid notification payload.' } });
    return;
  }

  const link: LinkNotification = {
    discordUserId: parsed.data.discordUserId,
    discordUsername: parsed.data.discordUsername ?? null,
    robloxUserId: parsed.data.robloxUserId,
    robloxUsername: parsed.data.robloxUsername,
    linkedAt: parsed.data.linkedAt ?? new Date().toISOString(),
  };

  const result = await deliverLinkNotification(options.client, options.pending, link, options.logger);
  options.logger.info('Delivered link notification', {
    discordUserId: link.discordUserId,
    robloxUserId: link.robloxUserId,
    replyEdited: result.replyEdited,
    dmSent: result.dmSent,
  });
  sendJson(res, 200, { ok: true, replyEdited: result.replyEdited, dmSent: result.dmSent });
}

/**
 * Tiny HTTP server owned by the bot. The API calls it after a Discord -> Roblox
 * link so the bot can confirm the link over the Discord gateway connection.
 */
export async function startNotifyServer(options: NotifyServerOptions): Promise<NotifyServer> {
  const server = createServer((req, res) => {
    void handleRequest(req, res, options).catch((error: unknown) => {
      options.logger.error('Internal notification failed', errorToLog(error));
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Internal error.' } });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port, options.host);
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;
  return {
    server,
    host: options.host,
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
