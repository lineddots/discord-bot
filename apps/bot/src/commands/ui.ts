import { EmbedBuilder, MessageFlags, type ChatInputCommandInteraction, type InteractionReplyOptions } from 'discord.js';
import { LinkError, errorToLog, type Logger } from '@linkbot/shared';

export const COLORS = {
  brand: 0x5865f2,
  success: 0x57f287,
  error: 0xed4245,
  warning: 0xfaa61a,
} as const;

export function ephemeralMessage(content: string): InteractionReplyOptions {
  return { content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

export function ephemeralEmbed(embed: EmbedBuilder): InteractionReplyOptions {
  return { embeds: [embed], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

export function errorEmbed(message: string): EmbedBuilder {
  return new EmbedBuilder().setColor(COLORS.error).setDescription(message);
}

export function robloxProfileUrl(robloxUserId: string): string {
  return `https://www.roblox.com/users/${encodeURIComponent(robloxUserId)}/profile`;
}

/** Escape Discord markdown so a username cannot change the layout of an embed. */
export function escapeMarkdown(value: string): string {
  return value.replace(/[\\*_`~|>]/g, '\\$&');
}

export function unixSeconds(date: Date | string): number {
  return Math.floor(new Date(date).getTime() / 1000);
}

/** Reply without letting a Discord API failure crash the command handler. */
export async function replySafely(
  interaction: ChatInputCommandInteraction,
  payload: InteractionReplyOptions,
  logger: Logger,
): Promise<void> {
  try {
    await interaction.reply(payload);
  } catch (error) {
    logger.warn('Could not send Discord reply', errorToLog(error));
  }
}

export async function replyWithError(
  interaction: ChatInputCommandInteraction,
  error: unknown,
  logger: Logger,
): Promise<void> {
  if (error instanceof LinkError) {
    await replySafely(interaction, ephemeralEmbed(errorEmbed(error.message)), logger);
    return;
  }
  logger.error('Command failed', errorToLog(error));
  await replySafely(interaction, ephemeralEmbed(errorEmbed('Something went wrong. Try again later.')), logger);
}
