import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { normalizeCode, redeemCodeFromDiscord } from '@linkbot/shared';
import { store } from '../store.js';
import { verifyAttemptLimiter } from '../limiters.js';
import { logger } from '../logger.js';
import { pendingLinks } from '../pendingLinks.js';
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

const log = logger.child('verify');

export const data = new SlashCommandBuilder()
  .setName('verify')
  .setDescription('Verify a linking code generated in the Roblox game')
  .addStringOption((option) =>
    option
      .setName('code')
      .setDescription('The code shown in the Roblox game')
      .setRequired(true)
      .setMinLength(4)
      .setMaxLength(32),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const limit = verifyAttemptLimiter.consume(`discord:${interaction.user.id}`);
  if (!limit.allowed) {
    await replySafely(
      interaction,
      ephemeralMessage(`Too many verification attempts. Try again in ${limit.retryAfterSeconds} seconds.`),
      log,
    );
    return;
  }

  const rawCode = interaction.options.getString('code', true);
  const code = normalizeCode(rawCode);
  if (!code) {
    await replySafely(interaction, ephemeralMessage('Enter the code shown in the Roblox game.'), log);
    return;
  }

  try {
    const link = await redeemCodeFromDiscord(store, {
      code,
      discordUserId: interaction.user.id,
      discordUsername: interaction.user.username,
    });
    const unix = unixSeconds(link.linkedAt);

    const embed = new EmbedBuilder()
      .setColor(COLORS.success)
      .setTitle('Roblox account linked')
      .setDescription(
        `Your Discord account is now linked to Roblox user **[${escapeMarkdown(link.robloxUsername)}](${robloxProfileUrl(link.robloxUserId)})**.`,
      )
      .addFields(
        { name: 'Roblox User ID', value: `\`${link.robloxUserId}\``, inline: true },
        { name: 'Linked at', value: `<t:${unix}:F> (<t:${unix}:R>)`, inline: true },
      )
      .setFooter({ text: 'Use /roblox to view your profile or /unlink to remove the link.' });

    // A pending /link reply for this user is no longer useful after a successful verify.
    pendingLinks.cancel(interaction.user.id);
    await interaction.reply(ephemeralEmbed(embed));
    log.info('Linked accounts (Roblox -> Discord)', {
      discordUserId: link.discordUserId,
      robloxUserId: link.robloxUserId,
    });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
