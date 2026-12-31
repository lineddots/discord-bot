import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { getLinkByDiscordUser } from '@linkbot/shared';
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

const log = logger.child('roblox');

export const data = new SlashCommandBuilder()
  .setName('roblox')
  .setDescription('View your linked Roblox profile');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    const link = await getLinkByDiscordUser(prisma, interaction.user.id);
    if (!link) {
      await replySafely(
        interaction,
        ephemeralMessage(
          'You do not have a linked Roblox account yet. Run `/link` here, or get a code in the Roblox game and run `/verify`.',
        ),
        log,
      );
      return;
    }

    const unix = unixSeconds(link.linkedAt);
    const embed = new EmbedBuilder()
      .setColor(COLORS.brand)
      .setTitle(`${escapeMarkdown(link.robloxUsername)} on Roblox`)
      .setURL(robloxProfileUrl(link.robloxUserId))
      .setDescription(
        `Your Discord account is linked to Roblox user **[${escapeMarkdown(link.robloxUsername)}](${robloxProfileUrl(link.robloxUserId)})**.`,
      )
      .addFields(
        { name: 'Roblox User ID', value: `\`${link.robloxUserId}\``, inline: true },
        { name: 'Linked since', value: `<t:${unix}:F> (<t:${unix}:R>)`, inline: true },
      )
      .setFooter({ text: 'Roblox profile data is shown from the link saved in the database.' });

    await replySafely(interaction, ephemeralEmbed(embed), log);
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
