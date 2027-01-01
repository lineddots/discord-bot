import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { liftBanForPlayer } from '@linkbot/shared';
import { store } from '../store.js';
import { logger } from '../logger.js';
import { requireSupportStaff } from '../support.js';
import {
  COLORS,
  ephemeralEmbed,
  escapeMarkdown,
  replyWithError,
  robloxProfileUrl,
  unixSeconds,
} from './ui.js';

const log = logger.child('unban');

export const data = new SlashCommandBuilder()
  .setName('unban')
  .setDescription('Lift a game ban for a Roblox player (support staff only)')
  .addStringOption((option) =>
    option
      .setName('player')
      .setDescription('Roblox username or User ID')
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(50),
  )
  .addStringOption((option) =>
    option
      .setName('reason')
      .setDescription('Why is the ban lifted? (optional)')
      .setRequired(false)
      .setMaxLength(500),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    requireSupportStaff(interaction);

    const player = interaction.options.getString('player', true).trim();
    const reason = interaction.options.getString('reason');
    const ban = await liftBanForPlayer(store, {
      player,
      reason,
      liftedByDiscordUserId: interaction.user.id,
    });

    const embed = new EmbedBuilder()
      .setColor(COLORS.success)
      .setTitle('Ban lifted')
      .setDescription(
        `[${escapeMarkdown(ban.robloxUsername)}](${robloxProfileUrl(ban.robloxUserId)}) can join the game again.`,
      )
      .addFields(
        { name: 'Roblox User ID', value: `\`${ban.robloxUserId}\``, inline: true },
        { name: 'Lifted by', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Lifted at', value: `<t:${unixSeconds(new Date())}:F>`, inline: true },
      );
    if (ban.liftReason) embed.addFields({ name: 'Reason', value: ban.liftReason });

    await interaction.reply(ephemeralEmbed(embed));
    log.info('Lifted Roblox ban', {
      robloxUserId: ban.robloxUserId,
      liftedByDiscordUserId: interaction.user.id,
    });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
