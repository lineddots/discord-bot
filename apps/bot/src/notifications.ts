import { EmbedBuilder, type MessageCreateOptions } from 'discord.js';
import { errorToLog, type Logger } from '@linkbot/shared';
import type { PendingLinkStore } from './pendingLinks.js';

export const SUCCESS_COLOR = 0x57f287;

export interface LinkNotification {
  discordUserId: string;
  discordUsername: string | null;
  robloxUserId: string;
  robloxUsername: string;
  /** ISO-8601 timestamp. */
  linkedAt: string;
}

/**
 * The part of the discord.js Client that the notification code needs.
 * A real `Client` satisfies it; tests pass a small fake object.
 */
export interface NotifyClient {
  users: {
    fetch(userId: string): Promise<{ send(options: MessageCreateOptions): Promise<unknown> }>;
  };
}

export interface DeliveryResult {
  replyEdited: boolean;
  dmSent: boolean;
}

export function robloxProfileUrl(robloxUserId: string): string {
  return `https://www.roblox.com/users/${encodeURIComponent(robloxUserId)}/profile`;
}

/** Escape Discord markdown so names cannot change the layout of an embed. */
function escapeMarkdown(value: string): string {
  return value.replace(/[\\*_`~|>]/g, '\\$&');
}

export function buildLinkedEmbed(link: LinkNotification, title: string, description: string): EmbedBuilder {
  const discordLabel = link.discordUsername ? `@${escapeMarkdown(link.discordUsername)}` : `<@${link.discordUserId}>`;
  const linkedUnix = Math.floor(new Date(link.linkedAt).getTime() / 1000);
  return new EmbedBuilder()
    .setColor(SUCCESS_COLOR)
    .setTitle(title)
    .setDescription(description)
    .addFields(
      { name: 'Roblox account', value: `[${escapeMarkdown(link.robloxUsername)}](${robloxProfileUrl(link.robloxUserId)})`, inline: true },
      { name: 'Roblox User ID', value: `\`${link.robloxUserId}\``, inline: true },
      { name: 'Discord account', value: discordLabel, inline: true },
      { name: 'Linked at', value: Number.isFinite(linkedUnix) ? `<t:${linkedUnix}:F>` : link.linkedAt },
    );
}

/**
 * Confirm a finished link to the Discord user:
 * 1. Edit the original `/link` reply, when this bot process still has it.
 * 2. Send a direct message. Users with closed DMs are skipped without an error.
 */
export async function deliverLinkNotification(
  client: NotifyClient,
  pending: PendingLinkStore,
  link: LinkNotification,
  logger: Logger,
): Promise<DeliveryResult> {
  const result: DeliveryResult = { replyEdited: false, dmSent: false };

  const interaction = pending.take(link.discordUserId);
  if (interaction) {
    try {
      await interaction.editReply({
        content: '',
        embeds: [
          buildLinkedEmbed(
            link,
            'Roblox account linked',
            'Your Roblox account is now linked to this Discord account. Use `/roblox` to view it or `/unlink` to remove the link.',
          ),
        ],
      });
      result.replyEdited = true;
    } catch (error) {
      logger.warn('Could not update the /link reply', { discordUserId: link.discordUserId, ...errorToLog(error) });
    }
  }

  try {
    const user = await client.users.fetch(link.discordUserId);
    await user.send({
      embeds: [
        buildLinkedEmbed(
          link,
          'Roblox account linked',
          'A Roblox account was just linked to your Discord account from inside the game.',
        ),
      ],
    });
    result.dmSent = true;
  } catch (error) {
    const discordCode = (error as { code?: number } | null)?.code;
    if (discordCode === 50007) {
      logger.info('Confirmation DM not sent: the user has direct messages closed', { discordUserId: link.discordUserId });
    } else {
      logger.warn('Could not send confirmation DM', { discordUserId: link.discordUserId, ...errorToLog(error) });
    }
  }

  return result;
}
