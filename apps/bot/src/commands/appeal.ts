import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { createBanAppeal } from '@linkbot/shared';
import { store } from '../store.js';
import { appealLimiter } from '../limiters.js';
import { logger } from '../logger.js';
import {
  buildAppealComponents,
  buildAppealEmbed,
  getSupportChannel,
} from '../support.js';
import { COLORS, ephemeralEmbed, ephemeralMessage, replySafely, replyWithError } from './ui.js';

const log = logger.child('appeal');

export const data = new SlashCommandBuilder()
  .setName('appeal')
  .setDescription('Appeal a game ban. Link your Roblox account first.')
  .addStringOption((option) =>
    option
      .setName('reason')
      .setDescription('Why should the ban be removed?')
      .setRequired(true)
      .setMinLength(10)
      .setMaxLength(1000),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const limit = appealLimiter.consume(`discord:${interaction.user.id}`);
  if (!limit.allowed) {
    await replySafely(
      interaction,
      ephemeralMessage(`Too many appeal attempts. Try again in ${limit.retryAfterSeconds} seconds.`),
      log,
    );
    return;
  }

  const reason = interaction.options.getString('reason', true).trim();
  if (reason.length < 10) {
    await replySafely(interaction, ephemeralMessage('Explain your appeal with at least 10 characters.'), log);
    return;
  }

  try {
    const channel = await getSupportChannel(interaction.client, log);
    const { report } = await createBanAppeal(store, {
      discordUserId: interaction.user.id,
      discordUsername: interaction.user.username,
      details: reason,
    });

    await channel.send({
      embeds: [buildAppealEmbed(report)],
      components: buildAppealComponents(report),
      allowedMentions: { parse: [] },
    });

    const embed = new EmbedBuilder()
      .setColor(COLORS.success)
      .setTitle('Ban appeal sent')
      .setDescription('The support team will review your appeal. You will get a DM when they decide.')
      .addFields({ name: 'Appeal ID', value: `\`${report.id}\`` });
    await replySafely(interaction, ephemeralEmbed(embed), log);
    log.info('Created ban appeal', {
      reportId: report.id,
      discordUserId: interaction.user.id,
      robloxUserId: report.robloxUserId,
    });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
