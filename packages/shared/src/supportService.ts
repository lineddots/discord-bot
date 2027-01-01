import { randomUUID } from 'node:crypto';
import { LinkError } from './errors.js';
import type {
  JsonLinkStore,
  LinkData,
  StoredBan,
  StoredLink,
  StoredReport,
  StoredVisit,
} from './store.js';

export interface PublicVisit {
  robloxUserId: string;
  robloxUsername: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface BanTarget {
  robloxUserId: string;
  robloxUsername: string;
}

function toPublicVisit(visit: StoredVisit): PublicVisit {
  return {
    robloxUserId: visit.robloxUserId,
    robloxUsername: visit.robloxUsername,
    firstSeenAt: new Date(visit.firstSeenAt),
    lastSeenAt: new Date(visit.lastSeenAt),
  };
}

/** Find a player in visits, then links, then bans. Numeric input is a User ID. */
function findRobloxIdentity(data: LinkData, query: string): BanTarget | null {
  const trimmed = query.trim();
  if (!trimmed) return null;

  if (/^\d{1,20}$/.test(trimmed)) {
    const visit = data.visits.find((candidate) => candidate.robloxUserId === trimmed);
    const link = data.links.find((candidate) => candidate.robloxUserId === trimmed);
    const ban = data.bans.find((candidate) => candidate.robloxUserId === trimmed);
    return {
      robloxUserId: trimmed,
      robloxUsername: visit?.robloxUsername ?? link?.robloxUsername ?? ban?.robloxUsername ?? trimmed,
    };
  }

  const lower = trimmed.toLowerCase();
  const visit = data.visits.find((candidate) => candidate.robloxUsername.toLowerCase() === lower);
  if (visit) return { robloxUserId: visit.robloxUserId, robloxUsername: visit.robloxUsername };
  const link = data.links.find((candidate) => candidate.robloxUsername.toLowerCase() === lower);
  if (link) return { robloxUserId: link.robloxUserId, robloxUsername: link.robloxUsername };
  const ban = data.bans.find((candidate) => candidate.robloxUsername.toLowerCase() === lower);
  if (ban) return { robloxUserId: ban.robloxUserId, robloxUsername: ban.robloxUsername };
  return null;
}

/** A linked account also proves that the player played: links are made in the game. */
function findPlayedPlayer(data: LinkData, query: string): StoredVisit | null {
  const identity = findRobloxIdentity(data, query);
  if (!identity) return null;
  const visit = data.visits.find((candidate) => candidate.robloxUserId === identity.robloxUserId);
  if (visit) return visit;
  const link = data.links.find((candidate) => candidate.robloxUserId === identity.robloxUserId);
  if (link) {
    return {
      robloxUserId: link.robloxUserId,
      robloxUsername: link.robloxUsername,
      firstSeenAt: link.linkedAt,
      lastSeenAt: link.linkedAt,
    };
  }
  return null;
}

/**
 * Record that players are in a game server. The game server sends this with a
 * signed request on join. Rejoining updates `lastSeenAt` instead of adding a row.
 */
export async function recordPlayerVisits(
  store: JsonLinkStore,
  players: { robloxUserId: string; robloxUsername: string }[],
): Promise<number> {
  if (players.length === 0) return 0;
  return store.transact((data) => {
    const now = new Date().toISOString();
    let recorded = 0;
    for (const player of players) {
      const existing = data.visits.find((candidate) => candidate.robloxUserId === player.robloxUserId);
      if (existing) {
        existing.robloxUsername = player.robloxUsername;
        existing.lastSeenAt = now;
      } else {
        data.visits.push({
          robloxUserId: player.robloxUserId,
          robloxUsername: player.robloxUsername,
          firstSeenAt: now,
          lastSeenAt: now,
        });
      }
      recorded += 1;
    }
    return recorded;
  });
}

export async function getPlayerVisit(store: JsonLinkStore, robloxUserId: string): Promise<PublicVisit | null> {
  const visit = await store.read((data) => data.visits.find((candidate) => candidate.robloxUserId === robloxUserId) ?? null);
  return visit ? toPublicVisit(visit) : null;
}

export async function getActiveBanForRobloxUser(store: JsonLinkStore, robloxUserId: string): Promise<StoredBan | null> {
  const ban = await store.read(
    (data) => data.bans.find((candidate) => candidate.robloxUserId === robloxUserId && candidate.active) ?? null,
  );
  return ban ? { ...ban } : null;
}

export interface ReportInput {
  discordUserId: string;
  discordUsername?: string | null;
  details: string;
}

function baseReport(input: ReportInput): StoredReport {
  return {
    id: randomUUID(),
    type: 'BUG',
    status: 'OPEN',
    discordUserId: input.discordUserId,
    discordUsername: input.discordUsername ?? null,
    details: input.details.trim(),
    createdAt: new Date().toISOString(),
    robloxUserId: null,
    robloxUsername: null,
    banId: null,
    banReason: null,
    resolvedAt: null,
    resolvedByDiscordUserId: null,
  };
}

export async function createBugReport(store: JsonLinkStore, input: ReportInput): Promise<StoredReport> {
  return store.transact((data) => {
    const report = baseReport(input);
    data.reports.push(report);
    return { ...report };
  });
}

export async function createPlayerReport(
  store: JsonLinkStore,
  input: ReportInput & { player: string },
): Promise<{ report: StoredReport; visit: PublicVisit }> {
  return store.transact((data) => {
    const visit = findPlayedPlayer(data, input.player);
    if (!visit) throw new LinkError('PLAYER_NOT_PLAYED');

    const report = baseReport(input);
    report.type = 'PLAYER';
    report.robloxUserId = visit.robloxUserId;
    report.robloxUsername = visit.robloxUsername;
    data.reports.push(report);
    return { report: { ...report }, visit: toPublicVisit(visit) };
  });
}

export async function createBanAppeal(
  store: JsonLinkStore,
  input: ReportInput,
): Promise<{ report: StoredReport; ban: StoredBan; link: StoredLink }> {
  return store.transact((data) => {
    const link = data.links.find((candidate) => candidate.discordUserId === input.discordUserId);
    if (!link) {
      throw new LinkError('NOT_LINKED', {
        message: 'Link your Roblox account first. Run /link or /verify, then run /appeal again.',
      });
    }

    const ban = data.bans.find((candidate) => candidate.robloxUserId === link.robloxUserId && candidate.active);
    if (!ban) {
      throw new LinkError('NOT_BANNED', {
        message: 'The linked Roblox account has no active ban. You can only appeal when you are banned.',
      });
    }

    const alreadyOpen = data.reports.some(
      (candidate) => candidate.type === 'APPEAL' && candidate.banId === ban.id && candidate.status === 'OPEN',
    );
    if (alreadyOpen) throw new LinkError('APPEAL_ALREADY_OPEN');

    const report = baseReport(input);
    report.type = 'APPEAL';
    report.robloxUserId = link.robloxUserId;
    report.robloxUsername = link.robloxUsername;
    report.banId = ban.id;
    report.banReason = ban.reason;
    data.reports.push(report);
    return { report: { ...report }, ban: { ...ban }, link: { ...link } };
  });
}

export async function banRobloxUser(
  store: JsonLinkStore,
  input: {
    player: string;
    reason: string;
    bannedByDiscordUserId: string | null;
    bannedByUsername: string;
  },
): Promise<StoredBan> {
  return store.transact((data) => {
    const trimmed = input.player.trim();
    const identity = findRobloxIdentity(data, trimmed);
    if (!identity && !/^\d{1,20}$/.test(trimmed)) {
      throw new LinkError('INVALID_INPUT', {
        message: 'No player found with that username. Use the Roblox User ID instead.',
      });
    }
    const target: BanTarget = identity ?? { robloxUserId: trimmed, robloxUsername: trimmed };

    if (data.bans.some((candidate) => candidate.robloxUserId === target.robloxUserId && candidate.active)) {
      throw new LinkError('ALREADY_BANNED');
    }

    const ban: StoredBan = {
      id: randomUUID(),
      robloxUserId: target.robloxUserId,
      robloxUsername: target.robloxUsername,
      reason: input.reason.trim(),
      bannedByDiscordUserId: input.bannedByDiscordUserId,
      bannedByUsername: input.bannedByUsername,
      bannedAt: new Date().toISOString(),
      active: true,
      liftedAt: null,
      liftedByDiscordUserId: null,
      liftReason: null,
    };
    data.bans.push(ban);
    return { ...ban };
  });
}

export async function liftBanForPlayer(
  store: JsonLinkStore,
  input: {
    player: string;
    reason?: string | null;
    liftedByDiscordUserId: string | null;
  },
): Promise<StoredBan> {
  return store.transact((data) => {
    const identity = findRobloxIdentity(data, input.player);
    const ban = identity
      ? data.bans.find((candidate) => candidate.robloxUserId === identity.robloxUserId && candidate.active)
      : undefined;
    if (!ban) throw new LinkError('NOT_BANNED');

    ban.active = false;
    ban.liftedAt = new Date().toISOString();
    ban.liftedByDiscordUserId = input.liftedByDiscordUserId;
    ban.liftReason = input.reason?.trim() || null;
    return { ...ban };
  });
}

export async function getReportById(store: JsonLinkStore, reportId: string): Promise<StoredReport | null> {
  const report = await store.read((data) => data.reports.find((candidate) => candidate.id === reportId) ?? null);
  return report ? { ...report } : null;
}

/**
 * Approve or deny an open appeal. Approval also lifts the linked ban.
 * Runs in one transaction so the report and the ban change together.
 */
export async function resolveAppeal(
  store: JsonLinkStore,
  input: {
    reportId: string;
    decision: 'APPROVE' | 'DENY';
    resolvedByDiscordUserId: string;
  },
): Promise<{ report: StoredReport; ban: StoredBan | null }> {
  return store.transact((data) => {
    const report = data.reports.find((candidate) => candidate.id === input.reportId);
    if (!report || report.type !== 'APPEAL') {
      throw new LinkError('INVALID_INPUT', { message: 'Appeal not found.' });
    }
    if (report.status !== 'OPEN') throw new LinkError('APPEAL_ALREADY_HANDLED');

    let ban: StoredBan | null = null;
    if (report.banId) {
      ban = data.bans.find((candidate) => candidate.id === report.banId) ?? null;
    }

    const now = new Date().toISOString();
    report.status = input.decision === 'APPROVE' ? 'APPROVED' : 'DENIED';
    report.resolvedAt = now;
    report.resolvedByDiscordUserId = input.resolvedByDiscordUserId;

    if (input.decision === 'APPROVE' && ban && ban.active) {
      ban.active = false;
      ban.liftedAt = now;
      ban.liftedByDiscordUserId = input.resolvedByDiscordUserId;
      ban.liftReason = 'Ban appeal approved';
    }

    return { report: { ...report }, ban: ban ? { ...ban } : null };
  });
}
