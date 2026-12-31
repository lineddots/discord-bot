import { Prisma, type AccountLink, type PrismaClient } from '@prisma/client';
import { CODE_TTL_MS } from './constants.js';
import { generateCode, hashCode, normalizeCode } from './codes.js';
import { LinkError } from './errors.js';

type CodeDirection = 'DISCORD_TO_ROBLOX' | 'ROBLOX_TO_DISCORD';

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

export function toPublicLink(link: AccountLink): PublicLink {
  return {
    discordUserId: link.discordUserId,
    discordUsername: link.discordUsername,
    robloxUserId: link.robloxUserId,
    robloxUsername: link.robloxUsername,
    linkedAt: link.linkedAt,
  };
}

function isUniqueConstraintError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function uniqueTarget(error: Prisma.PrismaClientKnownRequestError): string {
  const target = error.meta?.target;
  if (Array.isArray(target)) return target.join(',');
  if (typeof target === 'string') return target;
  return '';
}

async function insertCode(
  prisma: PrismaClient,
  data: {
    direction: CodeDirection;
    discordUserId?: string | null;
    discordUsername?: string | null;
    robloxUserId?: string | null;
    robloxUsername?: string | null;
  },
): Promise<CreatedCode> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);

  // A hash collision is practically impossible, but retry a few times anyway.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateCode();
    const codeHash = hashCode(code);
    try {
      await prisma.$transaction(async (tx) => {
        // Keep only one active code per account: expire earlier unused codes.
        if (data.discordUserId) {
          await tx.verificationCode.updateMany({
            where: { discordUserId: data.discordUserId, usedAt: null, expiresAt: { gt: now } },
            data: { expiresAt: now },
          });
        }
        if (data.robloxUserId) {
          await tx.verificationCode.updateMany({
            where: { robloxUserId: data.robloxUserId, usedAt: null, expiresAt: { gt: now } },
            data: { expiresAt: now },
          });
        }
        await tx.verificationCode.create({
          data: {
            codeHash,
            direction: data.direction,
            discordUserId: data.discordUserId ?? null,
            discordUsername: data.discordUsername ?? null,
            robloxUserId: data.robloxUserId ?? null,
            robloxUsername: data.robloxUsername ?? null,
            expiresAt,
            createdAt: now,
          },
        });
      });
      return { code, expiresAt, expiresInSeconds: CODE_TTL_MS / 1000 };
    } catch (error) {
      if (isUniqueConstraintError(error) && attempt < 4) continue;
      throw error;
    }
  }
  throw new Error('Could not generate a unique linking code.');
}

/**
 * Method 1, step 2-3: a Discord user runs `/link`.
 * The returned code is shown only to that Discord user and expires after 5 minutes.
 */
export async function createCodeForDiscordLink(
  prisma: PrismaClient,
  input: { discordUserId: string; discordUsername?: string | null },
): Promise<CreatedCode> {
  const existing = await prisma.accountLink.findUnique({ where: { discordUserId: input.discordUserId } });
  if (existing) {
    throw new LinkError('DISCORD_ALREADY_LINKED', {
      message: 'Your Discord account is already linked to a Roblox account. Run /unlink first.',
    });
  }
  return insertCode(prisma, {
    direction: 'DISCORD_TO_ROBLOX',
    discordUserId: input.discordUserId,
    discordUsername: input.discordUsername ?? null,
  });
}

/**
 * Method 2, step 4: the Roblox game server requests a code for a player.
 * The Roblox UserId must come from the server-side Player object.
 */
export async function createCodeForDiscordVerify(
  prisma: PrismaClient,
  input: { robloxUserId: string; robloxUsername: string },
): Promise<CreatedCode> {
  const existing = await prisma.accountLink.findUnique({ where: { robloxUserId: input.robloxUserId } });
  if (existing) {
    throw new LinkError('ROBLOX_ALREADY_LINKED', {
      message: 'This Roblox account is already linked to a Discord account. Run /unlink in Discord first.',
    });
  }
  return insertCode(prisma, {
    direction: 'ROBLOX_TO_DISCORD',
    robloxUserId: input.robloxUserId,
    robloxUsername: input.robloxUsername,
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

async function redeemCode(prisma: PrismaClient, input: RedeemInput): Promise<PublicLink> {
  const normalized = normalizeCode(input.code);
  if (!normalized) throw new LinkError('INVALID_CODE');

  const codeHash = hashCode(normalized);
  const now = new Date();

  try {
    const link = await prisma.$transaction(async (tx) => {
      const record = await tx.verificationCode.findUnique({ where: { codeHash } });
      if (!record || record.direction !== input.expectedDirection) throw new LinkError('INVALID_CODE');
      if (record.usedAt) throw new LinkError('CODE_USED');
      if (record.expiresAt.getTime() <= now.getTime()) throw new LinkError('CODE_EXPIRED');

      const discordUserId = input.discordUserId ?? record.discordUserId;
      if (!discordUserId) throw new LinkError('INVALID_CODE');

      // Duplicate prevention. The unique indexes below are the final guard
      // when two requests race each other.
      const discordTaken = await tx.accountLink.findUnique({ where: { discordUserId } });
      if (discordTaken) throw new LinkError('DISCORD_ALREADY_LINKED');

      const robloxTaken = await tx.accountLink.findUnique({ where: { robloxUserId: input.robloxUserId } });
      if (robloxTaken) throw new LinkError('ROBLOX_ALREADY_LINKED');

      // One-time use: only the transaction that flips usedAt may continue.
      // A concurrent request with the same code waits here and then sees count 0.
      const claimed = await tx.verificationCode.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw new LinkError('CODE_USED');

      return tx.accountLink.create({
        data: {
          discordUserId,
          discordUsername: input.discordUsername ?? record.discordUsername ?? null,
          robloxUserId: input.robloxUserId,
          robloxUsername: input.robloxUsername,
          linkedAt: now,
        },
      });
    });
    return toPublicLink(link);
  } catch (error) {
    if (error instanceof LinkError) throw error;
    if (isUniqueConstraintError(error)) {
      const target = uniqueTarget(error);
      if (target.includes('discordUserId')) throw new LinkError('DISCORD_ALREADY_LINKED');
      if (target.includes('robloxUserId')) throw new LinkError('ROBLOX_ALREADY_LINKED');
      throw new LinkError('DISCORD_ALREADY_LINKED', {
        message: 'One of these accounts is already linked. Run /unlink in Discord and try again.',
      });
    }
    throw error;
  }
}

/**
 * Method 1, step 7-8: the Roblox game server submits a code created by `/link`.
 * The Discord account is taken from the code itself.
 */
export async function redeemCodeFromRoblox(
  prisma: PrismaClient,
  input: { code: string; robloxUserId: string; robloxUsername: string },
): Promise<PublicLink> {
  return redeemCode(prisma, {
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
  prisma: PrismaClient,
  input: { code: string; discordUserId: string; discordUsername?: string | null },
): Promise<PublicLink> {
  const normalized = normalizeCode(input.code);
  if (!normalized) throw new LinkError('INVALID_CODE');

  const record = await prisma.verificationCode.findUnique({ where: { codeHash: hashCode(normalized) } });
  if (!record || record.direction !== 'ROBLOX_TO_DISCORD' || !record.robloxUserId) {
    throw new LinkError('INVALID_CODE');
  }

  return redeemCode(prisma, {
    code: normalized,
    expectedDirection: 'ROBLOX_TO_DISCORD',
    discordUserId: input.discordUserId,
    discordUsername: input.discordUsername ?? null,
    robloxUserId: record.robloxUserId,
    robloxUsername: record.robloxUsername ?? 'Unknown',
  });
}

/** Remove the link for a Discord user and invalidate that user's unused codes. */
export async function unlinkDiscordUser(prisma: PrismaClient, discordUserId: string): Promise<PublicLink> {
  const now = new Date();
  const existing = await prisma.accountLink.findUnique({ where: { discordUserId } });
  if (!existing) throw new LinkError('NOT_LINKED');

  await prisma.$transaction(async (tx) => {
    const deleted = await tx.accountLink.deleteMany({ where: { discordUserId } });
    if (deleted.count !== 1) throw new LinkError('NOT_LINKED');
    await tx.verificationCode.updateMany({
      where: { discordUserId, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    });
  });

  return toPublicLink(existing);
}

export async function getLinkByDiscordUser(
  prisma: PrismaClient,
  discordUserId: string,
): Promise<PublicLink | null> {
  const link = await prisma.accountLink.findUnique({ where: { discordUserId } });
  return link ? toPublicLink(link) : null;
}

export async function getLinkByRobloxUser(
  prisma: PrismaClient,
  robloxUserId: string,
): Promise<PublicLink | null> {
  const link = await prisma.accountLink.findUnique({ where: { robloxUserId } });
  return link ? toPublicLink(link) : null;
}

/** Newest unused, unexpired code created by `/link` for this Discord user. */
export async function getActiveCodeForDiscordUser(
  prisma: PrismaClient,
  discordUserId: string,
  now: Date = new Date(),
): Promise<ActiveCodeInfo | null> {
  const record = await prisma.verificationCode.findFirst({
    where: {
      discordUserId,
      direction: 'DISCORD_TO_ROBLOX',
      usedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true, expiresAt: true },
  });
  return record ?? null;
}
