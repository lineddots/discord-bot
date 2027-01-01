import { randomUUID } from 'node:crypto';
import { CODE_TTL_MS } from './constants.js';
import { generateCode, hashCode, normalizeCode } from './codes.js';
import { LinkError } from './errors.js';
import type { CodeDirection, JsonLinkStore, LinkData, StoredCode, StoredLink } from './store.js';

/** Link data that is safe to show to users on both sides. */
export interface PublicLink {
  discordUserId: string;
  discordUsername: string | null;
  robloxUserId: string;
  robloxUsername: string;
  linkedAt: Date;
}

export interface CreatedCode {
  code: string;
  expiresAt: Date;
  expiresInSeconds: number;
}

export interface ActiveCodeInfo {
  createdAt: Date;
  expiresAt: Date;
}

function toPublicLink(link: StoredLink): PublicLink {
  return {
    discordUserId: link.discordUserId,
    discordUsername: link.discordUsername,
    robloxUserId: link.robloxUserId,
    robloxUsername: link.robloxUsername,
    linkedAt: new Date(link.linkedAt),
  };
}

interface NewCodeFields {
  direction: CodeDirection;
  discordUserId?: string | null;
  discordUsername?: string | null;
  robloxUserId?: string | null;
  robloxUsername?: string | null;
}

/**
 * Add a code to the data being changed. Runs inside `store.transact`, so the
 * caller holds the write lock.
 */
function insertCode(data: LinkData, fields: NewCodeFields): CreatedCode {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);

  // Keep only one active code per account: expire earlier unused codes.
  for (const code of data.codes) {
    if (code.usedAt !== null) continue;
    if (new Date(code.expiresAt).getTime() <= now.getTime()) continue;
    const sameDiscord = Boolean(fields.discordUserId) && code.discordUserId === fields.discordUserId;
    const sameRoblox = Boolean(fields.robloxUserId) && code.robloxUserId === fields.robloxUserId;
    if (sameDiscord || sameRoblox) code.expiresAt = now.toISOString();
  }

  let code = '';
  let codeHash = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = generateCode();
    const candidateHash = hashCode(candidate);
    if (!data.codes.some((record) => record.codeHash === candidateHash)) {
      code = candidate;
      codeHash = candidateHash;
      break;
    }
  }
  if (!code) throw new Error('Could not generate a unique linking code.');

  const record: StoredCode = {
    id: randomUUID(),
    codeHash,
    direction: fields.direction,
    discordUserId: fields.discordUserId ?? null,
    discordUsername: fields.discordUsername ?? null,
    robloxUserId: fields.robloxUserId ?? null,
    robloxUsername: fields.robloxUsername ?? null,
    expiresAt: expiresAt.toISOString(),
    usedAt: null,
    createdAt: now.toISOString(),
  };
  data.codes.push(record);

  return { code, expiresAt, expiresInSeconds: CODE_TTL_MS / 1000 };
}

/**
 * Method 1, step 2-3: a Discord user runs `/link`.
 * The returned code is shown only to that Discord user and expires after 5 minutes.
 */
export async function createCodeForDiscordLink(
  store: JsonLinkStore,
  input: { discordUserId: string; discordUsername?: string | null },
): Promise<CreatedCode> {
  return store.transact((data) => {
    if (data.links.some((link) => link.discordUserId === input.discordUserId)) {
      throw new LinkError('DISCORD_ALREADY_LINKED', {
        message: 'Your Discord account is already linked to a Roblox account. Run /unlink first.',
      });
    }
    return insertCode(data, {
      direction: 'DISCORD_TO_ROBLOX',
      discordUserId: input.discordUserId,
      discordUsername: input.discordUsername ?? null,
    });
  });
}

/**
 * Method 2, step 4: the Roblox game server requests a code for a player.
 * The Roblox UserId must come from the server-side Player object.
 */
export async function createCodeForDiscordVerify(
  store: JsonLinkStore,
  input: { robloxUserId: string; robloxUsername: string },
): Promise<CreatedCode> {
  return store.transact((data) => {
    if (data.links.some((link) => link.robloxUserId === input.robloxUserId)) {
      throw new LinkError('ROBLOX_ALREADY_LINKED', {
        message: 'This Roblox account is already linked to a Discord account. Run /unlink in Discord first.',
      });
    }
    return insertCode(data, {
      direction: 'ROBLOX_TO_DISCORD',
      robloxUserId: input.robloxUserId,
      robloxUsername: input.robloxUsername,
    });
  });
}

interface RedeemInput {
  code: string;
  expectedDirection: CodeDirection;
  /** Required for Roblox -> Discord (`/verify`). Taken from the code for Discord -> Roblox. */
  discordUserId?: string;
  discordUsername?: string | null;
  robloxUserId: string;
  robloxUsername: string;
}

async function redeemCode(store: JsonLinkStore, input: RedeemInput): Promise<PublicLink> {
  const normalized = normalizeCode(input.code);
  if (!normalized) throw new LinkError('INVALID_CODE');

  const codeHash = hashCode(normalized);

  return store.transact((data) => {
    const now = new Date();
    const record = data.codes.find((candidate) => candidate.codeHash === codeHash);
    if (!record || record.direction !== input.expectedDirection) throw new LinkError('INVALID_CODE');
    if (record.usedAt) throw new LinkError('CODE_USED');
    if (new Date(record.expiresAt).getTime() <= now.getTime()) throw new LinkError('CODE_EXPIRED');

    const discordUserId = input.discordUserId ?? record.discordUserId;
    if (!discordUserId) throw new LinkError('INVALID_CODE');

    // Duplicate prevention. The write lock makes these checks and the insert
    // one atomic step, so no other request can link either account in between.
    if (data.links.some((link) => link.discordUserId === discordUserId)) throw new LinkError('DISCORD_ALREADY_LINKED');
    if (data.links.some((link) => link.robloxUserId === input.robloxUserId)) throw new LinkError('ROBLOX_ALREADY_LINKED');

    // One-time use: mark the code used in the same write that creates the link.
    // If anything throws before the write, the file stays unchanged.
    record.usedAt = now.toISOString();
    const link: StoredLink = {
      id: randomUUID(),
      discordUserId,
      discordUsername: input.discordUsername ?? record.discordUsername ?? null,
      robloxUserId: input.robloxUserId,
      robloxUsername: input.robloxUsername,
      linkedAt: now.toISOString(),
    };
    data.links.push(link);
    return toPublicLink(link);
  });
}

/**
 * Method 1, step 7-8: the Roblox game server submits a code created by `/link`.
 * The Discord account is taken from the code itself.
 */
export async function redeemCodeFromRoblox(
  store: JsonLinkStore,
  input: { code: string; robloxUserId: string; robloxUsername: string },
): Promise<PublicLink> {
  return redeemCode(store, {
    code: input.code,
    expectedDirection: 'DISCORD_TO_ROBLOX',
    robloxUserId: input.robloxUserId,
    robloxUsername: input.robloxUsername,
  });
}

/**
 * Method 2, step 6-7: a Discord user runs `/verify CODE` with a code created in the game.
 * The Roblox account is taken from the code itself.
 */
export async function redeemCodeFromDiscord(
  store: JsonLinkStore,
  input: { code: string; discordUserId: string; discordUsername?: string | null },
): Promise<PublicLink> {
  const normalized = normalizeCode(input.code);
  if (!normalized) throw new LinkError('INVALID_CODE');

  const codeHash = hashCode(normalized);
  const record = await store.read((data) => data.codes.find((candidate) => candidate.codeHash === codeHash) ?? null);
  if (!record || record.direction !== 'ROBLOX_TO_DISCORD' || !record.robloxUserId) {
    throw new LinkError('INVALID_CODE');
  }

  return redeemCode(store, {
    code: normalized,
    expectedDirection: 'ROBLOX_TO_DISCORD',
    discordUserId: input.discordUserId,
    discordUsername: input.discordUsername ?? null,
    robloxUserId: record.robloxUserId,
    robloxUsername: record.robloxUsername ?? 'Unknown',
  });
}

/** Remove the link for a Discord user and invalidate that user's unused codes. */
export async function unlinkDiscordUser(store: JsonLinkStore, discordUserId: string): Promise<PublicLink> {
  return store.transact((data) => {
    const index = data.links.findIndex((link) => link.discordUserId === discordUserId);
    if (index === -1) throw new LinkError('NOT_LINKED');

    const removed = data.links.splice(index, 1)[0]!;
    const now = new Date();
    for (const code of data.codes) {
      if (code.discordUserId !== discordUserId || code.usedAt !== null) continue;
      if (new Date(code.expiresAt).getTime() > now.getTime()) code.expiresAt = now.toISOString();
    }
    return toPublicLink(removed);
  });
}

export async function getLinkByDiscordUser(store: JsonLinkStore, discordUserId: string): Promise<PublicLink | null> {
  const link = await store.read((data) => data.links.find((candidate) => candidate.discordUserId === discordUserId) ?? null);
  return link ? toPublicLink(link) : null;
}

export async function getLinkByRobloxUser(store: JsonLinkStore, robloxUserId: string): Promise<PublicLink | null> {
  const link = await store.read((data) => data.links.find((candidate) => candidate.robloxUserId === robloxUserId) ?? null);
  return link ? toPublicLink(link) : null;
}

/** Newest unused, unexpired code created by `/link` for this Discord user. */
export async function getActiveCodeForDiscordUser(
  store: JsonLinkStore,
  discordUserId: string,
  now: Date = new Date(),
): Promise<ActiveCodeInfo | null> {
  const record = await store.read((data) => {
    const matches = data.codes.filter(
      (code) =>
        code.discordUserId === discordUserId &&
        code.direction === 'DISCORD_TO_ROBLOX' &&
        code.usedAt === null &&
        new Date(code.expiresAt).getTime() > now.getTime(),
    );
    matches.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return matches[0] ?? null;
  });
  return record ? { createdAt: new Date(record.createdAt), expiresAt: new Date(record.expiresAt) } : null;
}
