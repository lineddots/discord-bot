import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { ROBLOX_SIGNATURE_WINDOW_MS } from './constants.js';

/** Header names used by the Roblox game server and the API. */
export const ROBLOX_AUTH_HEADERS = {
  timestamp: 'x-roblox-timestamp',
  nonce: 'x-roblox-nonce',
  signature: 'x-roblox-signature',
} as const;

export interface RobloxSignedRequest {
  method: string;
  /** Request path including the query string, exactly as sent (for example `/api/roblox/codes`). */
  path: string;
  /** Unix time in seconds, as a decimal string. */
  timestamp: string;
  nonce: string;
  /** Raw request body. Use an empty string when there is no body. */
  body: string;
}

/**
 * Canonical string: METHOD \n PATH \n TIMESTAMP \n NONCE \n BODY.
 * The Roblox module `Hmac.lua` builds the same string (see apps/roblox).
 */
export function buildCanonicalString(request: RobloxSignedRequest): string {
  return [request.method.toUpperCase(), request.path, request.timestamp, request.nonce, request.body].join('\n');
}

export function buildRobloxSignature(secret: string, request: RobloxSignedRequest): string {
  return createHmac('sha256', secret).update(buildCanonicalString(request), 'utf8').digest('hex');
}

export interface CreateRobloxHeadersInput {
  method: string;
  path: string;
  body: string;
  timestamp?: number;
  nonce?: string;
}

/** Create the signed headers the Roblox server sends. Used by tests and the game-server simulator. */
export function createRobloxAuthHeaders(secret: string, input: CreateRobloxHeadersInput): Record<string, string> {
  const timestamp = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? randomUUID();
  const signature = buildRobloxSignature(secret, {
    method: input.method,
    path: input.path,
    timestamp,
    nonce,
    body: input.body,
  });
  return {
    'X-Roblox-Timestamp': timestamp,
    'X-Roblox-Nonce': nonce,
    'X-Roblox-Signature': signature,
  };
}

/**
 * Remembers nonces for a limited time. A valid signed request can be replayed
 * by a network attacker only if it is seen again, so every nonce is accepted once.
 */
export class NonceStore {
  private readonly seen = new Map<string, number>();
  private readonly retentionMs: number;

  constructor(retentionMs: number = ROBLOX_SIGNATURE_WINDOW_MS * 2) {
    this.retentionMs = retentionMs;
  }

  /** Returns false when the nonce was already used. */
  use(nonce: string, now: number = Date.now()): boolean {
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt <= now) this.seen.delete(key);
    }
    if (this.seen.has(nonce)) return false;
    this.seen.set(nonce, now + this.retentionMs);
    return true;
  }

  clear(): void {
    this.seen.clear();
  }
}

export interface VerifyRobloxRequestOptions {
  secret: string;
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  nonceStore: NonceStore;
  now?: number;
  windowMs?: number;
}

export type RobloxAuthFailure =
  | 'missing_headers'
  | 'bad_timestamp'
  | 'expired'
  | 'bad_signature'
  | 'replay';

export type RobloxAuthResult = { ok: true } | { ok: false; reason: RobloxAuthFailure };

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  // Node lowercases incoming header names. Accept either case for other callers.
  const value = headers[name] ?? headers[name.toUpperCase()];
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length === 1) return value[0] ?? null;
  return null;
}

/** Check that a string looks like a 64-character lowercase hex signature. */
function isHexSignature(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

/**
 * Verify a signed Roblox server request:
 * 1. Required headers must exist and have the expected shape.
 * 2. The HMAC-SHA256 signature must match (constant-time compare).
 * 3. The timestamp must be inside the allowed clock window.
 * 4. The nonce must not have been used before (replay protection).
 */
export function verifyRobloxRequest(options: VerifyRobloxRequestOptions): RobloxAuthResult {
  const timestamp = readHeader(options.headers, ROBLOX_AUTH_HEADERS.timestamp);
  const nonce = readHeader(options.headers, ROBLOX_AUTH_HEADERS.nonce);
  const signature = readHeader(options.headers, ROBLOX_AUTH_HEADERS.signature);

  if (!timestamp || !nonce || !signature) return { ok: false, reason: 'missing_headers' };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, reason: 'bad_timestamp' };
  if (!/^[A-Za-z0-9-]{8,64}$/.test(nonce)) return { ok: false, reason: 'missing_headers' };
  if (!isHexSignature(signature)) return { ok: false, reason: 'bad_signature' };

  const expected = buildRobloxSignature(options.secret, {
    method: options.method,
    path: options.path,
    timestamp,
    nonce,
    body: options.body,
  });

  const expectedBuffer = Buffer.from(expected, 'hex');
  const providedBuffer = Buffer.from(signature, 'hex');
  if (expectedBuffer.length !== providedBuffer.length || !timingSafeEqual(expectedBuffer, providedBuffer)) {
    return { ok: false, reason: 'bad_signature' };
  }

  const now = options.now ?? Date.now();
  const windowMs = options.windowMs ?? ROBLOX_SIGNATURE_WINDOW_MS;
  const requestTimeMs = Number(timestamp) * 1000;
  if (!Number.isFinite(requestTimeMs) || Math.abs(now - requestTimeMs) > windowMs) {
    return { ok: false, reason: 'expired' };
  }

  if (!options.nonceStore.use(nonce, now)) {
    return { ok: false, reason: 'replay' };
  }

  return { ok: true };
}
