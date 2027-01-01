import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type CodeDirection = 'DISCORD_TO_ROBLOX' | 'ROBLOX_TO_DISCORD';

export interface StoredLink {
  id: string;
  discordUserId: string;
  discordUsername: string | null;
  robloxUserId: string;
  robloxUsername: string;
  /** ISO 8601 timestamp. */
  linkedAt: string;
}

export interface StoredCode {
  id: string;
  codeHash: string;
  direction: CodeDirection;
  discordUserId: string | null;
  discordUsername: string | null;
  robloxUserId: string | null;
  robloxUsername: string | null;
  /** ISO 8601 timestamp. */
  expiresAt: string;
  /** ISO 8601 timestamp, or null while unused. */
  usedAt: string | null;
  /** ISO 8601 timestamp. */
  createdAt: string;
}

export type ReportType = 'BUG' | 'PLAYER' | 'APPEAL';
export type ReportStatus = 'OPEN' | 'APPROVED' | 'DENIED';

export interface StoredReport {
  id: string;
  type: ReportType;
  status: ReportStatus;
  discordUserId: string;
  discordUsername: string | null;
  details: string;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** Roblox target for PLAYER reports, or the linked player for APPEAL reports. */
  robloxUserId: string | null;
  robloxUsername: string | null;
  /** Ban being appealed, for APPEAL reports. */
  banId: string | null;
  banReason: string | null;
  /** ISO 8601 timestamp, or null while open. */
  resolvedAt: string | null;
  resolvedByDiscordUserId: string | null;
}

/** One Roblox player seen in the game. Used to verify player reports. */
export interface StoredVisit {
  robloxUserId: string;
  robloxUsername: string;
  /** ISO 8601 timestamp. */
  firstSeenAt: string;
  /** ISO 8601 timestamp. */
  lastSeenAt: string;
}

export interface StoredBan {
  id: string;
  robloxUserId: string;
  robloxUsername: string;
  reason: string;
  bannedByDiscordUserId: string | null;
  bannedByUsername: string;
  /** ISO 8601 timestamp. */
  bannedAt: string;
  active: boolean;
  /** ISO 8601 timestamp, or null while active. */
  liftedAt: string | null;
  liftedByDiscordUserId: string | null;
  liftReason: string | null;
}

export interface LinkData {
  version: 1;
  links: StoredLink[];
  codes: StoredCode[];
  reports: StoredReport[];
  visits: StoredVisit[];
  bans: StoredBan[];
}

const LOCK_TIMEOUT_MS = 10_000;
const LOCK_STALE_MS = 15_000;
const LOCK_RETRY_MS = 15;

export function resolveDataFile(): string {
  const configured = process.env.DATA_FILE?.trim();
  return path.resolve(process.cwd(), configured && configured.length > 0 ? configured : path.join('data', 'db.json'));
}

function emptyData(): LinkData {
  return { version: 1, links: [], codes: [], reports: [], visits: [], bans: [] };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readData(filePath: string): Promise<LinkData> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyData();
    throw error;
  }
  if (!raw.trim()) return emptyData();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`The data file ${filePath} is not valid JSON. Fix or restore it, then start again.`);
  }
  const data = parsed as Partial<LinkData> | null;
  if (!data || typeof data !== 'object' || !Array.isArray(data.links) || !Array.isArray(data.codes)) {
    throw new Error(`The data file ${filePath} has an unexpected format. Fix or restore it, then start again.`);
  }
  // Older data files have no support arrays. Treat missing arrays as empty.
  return {
    version: 1,
    links: data.links,
    codes: data.codes,
    reports: Array.isArray(data.reports) ? data.reports : [],
    visits: Array.isArray(data.visits) ? data.visits : [],
    bans: Array.isArray(data.bans) ? data.bans : [],
  };
}

async function writeData(filePath: string, data: LinkData): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  await rename(tempPath, filePath);
}

/**
 * Cross-process lock built on exclusive file creation. The API and the bot are
 * separate processes that share the same JSON file, so every write must hold
 * this lock.
 */
async function acquireLock(lockPath: string): Promise<() => Promise<void>> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const handle = await open(lockPath, 'wx');
      await handle.writeFile(`${process.pid}\n`, 'utf8');
      await handle.close();
      return async () => {
        await unlink(lockPath).catch(() => undefined);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;

      // Remove a lock left behind by a crashed process.
      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await unlink(lockPath).catch(() => undefined);
          continue;
        }
      } catch {
        // The lock disappeared between open and stat; try again.
        continue;
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for the data file lock (${lockPath}). Delete the lock file if no other process is running.`);
      }
      await sleep(LOCK_RETRY_MS + Math.floor(Math.random() * 10));
    }
  }
}

/**
 * Small JSON-file data store. Data lives in `data/db.json` (or DATA_FILE).
 * Writes use a lock file and an atomic rename, so the API and the bot can share
 * one file safely.
 */
export class JsonLinkStore {
  readonly filePath: string;
  private readonly lockPath: string;

  constructor(options: { filePath?: string } = {}) {
    this.filePath = options.filePath ?? resolveDataFile();
    this.lockPath = `${this.filePath}.lock`;
  }

  /** Read a snapshot without changing the file. Writes are atomic renames. */
  async read<T>(reader: (data: LinkData) => T): Promise<T> {
    const data = await readData(this.filePath);
    return reader(data);
  }

  /**
   * Run `change` with exclusive write access to the file. The result is saved
   * only when `change` finishes without an error; a thrown error leaves the
   * file unchanged (the same effect as a rolled-back transaction).
   */
  async transact<T>(change: (data: LinkData) => T | Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const release = await acquireLock(this.lockPath);
    try {
      const data = await readData(this.filePath);
      const result = await change(data);
      await writeData(this.filePath, data);
      return result;
    } finally {
      await release();
    }
  }

  /** Remove every stored record. Used by the automated tests. */
  async clear(): Promise<void> {
    await this.transact((data) => {
      data.links = [];
      data.codes = [];
      data.reports = [];
      data.visits = [];
      data.bans = [];
    });
  }
}
