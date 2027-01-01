import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { unlinkDiscordUser } from '@linkbot/shared';
import { store } from '../store.js';
import { logger } from '../logger.js';
import { pendingLinks } from '../pendingLinks.js';
import { COLORS, ephemeralEmbed, escapeMarkdown, replyWithError, robloxProfileUrl } from './ui.js';

const log = logger.child('unlink');

export const data = new SlashCommandBuilder()
  .setName('unlink')
  .setDescription('Unlink your Roblox account from your Discord account');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    const link = await unlinkDiscordUser(store, interaction.user.id);
    pendingLinks.cancel(interaction.user.id);

    const embed = new EmbedBuilder()
      .setColor(COLORS.success)
      .setTitle('Roblox account unlinked')
      .setDescription(
        `Your Discord account is no longer linked to Roblox user **[${escapeMarkdown(link.robloxUsername)}](${robloxProfileUrl(link.robloxUserId)})**.`,
      )
      .setFooter({ text: 'You can link again at any time with /link or the in-game panel.' });

    await interaction.reply(ephemeralEmbed(embed));
    log.info('Unlinked accounts', { discordUserId: link.discordUserId, robloxUserId: link.robloxUserId });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
