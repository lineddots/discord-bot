import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { banRobloxUser } from '@linkbot/shared';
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

const log = logger.child('ban');

export const data = new SlashCommandBuilder()
  .setName('ban')
  .setDescription('Ban a Roblox player from the game (support staff only)')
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
      .setDescription('Why is the player banned?')
      .setRequired(true)
      .setMinLength(3)
      .setMaxLength(500),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    requireSupportStaff(interaction);

    const player = interaction.options.getString('player', true).trim();
    const reason = interaction.options.getString('reason', true).trim();
    const ban = await banRobloxUser(store, {
      player,
      reason,
      bannedByDiscordUserId: interaction.user.id,
      bannedByUsername: interaction.user.username,
    });

    const embed = new EmbedBuilder()
      .setColor(COLORS.warning)
      .setTitle('Player banned')
      .setDescription(
        `[${escapeMarkdown(ban.robloxUsername)}](${robloxProfileUrl(ban.robloxUserId)}) is now banned in the game.`,
      )
      .addFields(
        { name: 'Roblox User ID', value: `\`${ban.robloxUserId}\``, inline: true },
        { name: 'Banned by', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Banned at', value: `<t:${unixSeconds(ban.bannedAt)}:F>`, inline: true },
        { name: 'Reason', value: ban.reason },
      )
      .setFooter({ text: 'The game checks this ban when the player joins. The player can use /appeal in Discord.' });

    await interaction.reply(ephemeralEmbed(embed));
    log.info('Banned Roblox player', {
      robloxUserId: ban.robloxUserId,
      bannedByDiscordUserId: interaction.user.id,
    });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
