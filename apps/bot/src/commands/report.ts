import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { createBugReport, createPlayerReport } from '@linkbot/shared';
import { store } from '../store.js';
import { supportReportLimiter } from '../limiters.js';
import { logger } from '../logger.js';
import { buildBugReportEmbed, buildPlayerReportEmbed, getSupportChannel } from '../support.js';
import { COLORS, ephemeralEmbed, ephemeralMessage, replySafely, replyWithError } from './ui.js';

const log = logger.child('report');

export const data = new SlashCommandBuilder()
  .setName('report')
  .setDescription('Report a bug or a player to the support team')
  .addSubcommand((subcommand) =>
    subcommand
      .setName('bug')
      .setDescription('Report a bug in the game or bot')
      .addStringOption((option) =>
        option
          .setName('details')
          .setDescription('What went wrong? Include what you were doing.')
          .setRequired(true)
          .setMinLength(10)
          .setMaxLength(1000),
      ),
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('player')
      .setDescription('Report a player. The player must have played the game.')
      .addStringOption((option) =>
        option
          .setName('player')
          .setDescription('Roblox username or User ID of the player')
          .setRequired(true)
          .setMinLength(3)
          .setMaxLength(50),
      )
      .addStringOption((option) =>
        option
          .setName('reason')
          .setDescription('What did the player do?')
          .setRequired(true)
          .setMinLength(5)
          .setMaxLength(1000),
      ),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const limit = supportReportLimiter.consume(`discord:${interaction.user.id}`);
  if (!limit.allowed) {
    await replySafely(
      interaction,
      ephemeralMessage(`Too many reports. Try again in ${limit.retryAfterSeconds} seconds.`),
      log,
    );
    return;
  }

  const subcommand = interaction.options.getSubcommand(true);

  try {
    // Fail before saving if the support channel is not set up.
    const channel = await getSupportChannel(interaction.client, log);

    if (subcommand === 'bug') {
      const details = interaction.options.getString('details', true).trim();
      if (details.length < 10) {
        await replySafely(interaction, ephemeralMessage('Add more detail to the bug report (at least 10 characters).'), log);
        return;
      }

      const report = await createBugReport(store, {
        discordUserId: interaction.user.id,
        discordUsername: interaction.user.username,
        details,
      });
      await channel.send({ embeds: [buildBugReportEmbed(report)], allowedMentions: { parse: [] } });

      const embed = new EmbedBuilder()
        .setColor(COLORS.success)
        .setTitle('Bug report sent')
        .setDescription('Thanks. The support team can now see your report.')
        .addFields({ name: 'Report ID', value: `\`${report.id}\`` });
      await replySafely(interaction, ephemeralEmbed(embed), log);
      log.info('Created bug report', { reportId: report.id, discordUserId: interaction.user.id });
      return;
    }

    if (subcommand === 'player') {
      const player = interaction.options.getString('player', true).trim();
      const reason = interaction.options.getString('reason', true).trim();
      if (reason.length < 5) {
        await replySafely(interaction, ephemeralMessage('Add more detail to the player report (at least 5 characters).'), log);
        return;
      }

      const { report, visit } = await createPlayerReport(store, {
        discordUserId: interaction.user.id,
        discordUsername: interaction.user.username,
        details: reason,
        player,
      });
      await channel.send({
        embeds: [buildPlayerReportEmbed(report, visit.lastSeenAt.toISOString())],
        allowedMentions: { parse: [] },
      });

      const embed = new EmbedBuilder()
        .setColor(COLORS.success)
        .setTitle('Player report sent')
        .setDescription('Thanks. The support team can now see your report.')
        .addFields(
          { name: 'Reported player', value: report.robloxUsername ?? player, inline: true },
          { name: 'Report ID', value: `\`${report.id}\``, inline: true },
        );
      await replySafely(interaction, ephemeralEmbed(embed), log);
      log.info('Created player report', {
        reportId: report.id,
        discordUserId: interaction.user.id,
        robloxUserId: report.robloxUserId,
      });
      return;
    }

    await replySafely(interaction, ephemeralMessage('Unknown report type.'), log);
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
