import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { getActiveCodeForDiscordUser, getLinkByDiscordUser } from '@linkbot/shared';
import { prisma } from '../db.js';
import { logger } from '../logger.js';
import {
  COLORS,
  ephemeralEmbed,
  ephemeralMessage,
  escapeMarkdown,
  replySafely,
  replyWithError,
  robloxProfileUrl,
  unixSeconds,
} from './ui.js';

const log = logger.child('linkstatus');

export const data = new SlashCommandBuilder()
  .setName('linkstatus')
  .setDescription('Check whether your Discord account is linked to a Roblox account');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    const link = await getLinkByDiscordUser(prisma, interaction.user.id);

    if (link) {
      const unix = unixSeconds(link.linkedAt);
      const embed = new EmbedBuilder()
        .setColor(COLORS.success)
        .setTitle('Linking status: linked')
        .setDescription(
          `Your Discord account is linked to Roblox user **[${escapeMarkdown(link.robloxUsername)}](${robloxProfileUrl(link.robloxUserId)})**.`,
        )
        .addFields(
          { name: 'Roblox User ID', value: `\`${link.robloxUserId}\``, inline: true },
          { name: 'Linked since', value: `<t:${unix}:F> (<t:${unix}:R>)`, inline: true },
        );
      await replySafely(interaction, ephemeralEmbed(embed), log);
      return;
    }

    const activeCode = await getActiveCodeForDiscordUser(prisma, interaction.user.id);
    const parts = ['Your Discord account is **not linked** to a Roblox account.'];
    if (activeCode) {
      parts.push(
        `You have an active linking code that expires <t:${unixSeconds(activeCode.expiresAt)}:R>. Enter it in the Roblox game under **I have a code from Discord**.`,
      );
    }
    parts.push(
      'Run `/link` to get a code here. Or open the **Account Link** panel in the Roblox game to get a code, then run `/verify` here.',
    );

    await replySafely(interaction, ephemeralMessage(parts.join('\n\n')), log);
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
