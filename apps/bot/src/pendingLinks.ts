import type { ChatInputCommandInteraction } from 'discord.js';

interface PendingEntry {
  interaction: ChatInputCommandInteraction;
  createdAt: number;
}

/** A `/link` reply can be edited for 15 minutes. Older entries are useless. */
export const PENDING_LINK_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Remembers the ephemeral `/link` reply of each Discord user so the bot can
 * edit it with a confirmation when the Roblox game finishes the link.
 */
export class PendingLinkStore {
  private readonly entries = new Map<string, PendingEntry>();

  register(discordUserId: string, interaction: ChatInputCommandInteraction, now: number = Date.now()): void {
    this.prune(now);
    this.entries.set(discordUserId, { interaction, createdAt: now });
  }

  /** Return and remove the pending interaction for this user, if any. */
  take(discordUserId: string, now: number = Date.now()): ChatInputCommandInteraction | null {
    this.prune(now);
    const entry = this.entries.get(discordUserId);
    if (!entry) return null;
    this.entries.delete(discordUserId);
    return entry.interaction;
  }

  cancel(discordUserId: string): void {
    this.entries.delete(discordUserId);
  }

  prune(now: number = Date.now()): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.createdAt > PENDING_LINK_MAX_AGE_MS) this.entries.delete(key);
    }
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Process-wide store used by the `/link` command and the notification server. */
export const pendingLinks = new PendingLinkStore();
