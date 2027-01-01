import { EmbedBuilder, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { getLinkByDiscordUser } from '@linkbot/shared';
import { store } from '../store.js';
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

const log = logger.child('whois');

export const data = new SlashCommandBuilder()
  .setName('whois')
  .setDescription("View a Discord user's linked Roblox account")
  .addUserOption((option) =>
    option.setName('user').setDescription('The Discord user to look up').setRequired(true),
  );

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const target = interaction.options.getUser('user', true);

  try {
    const link = await getLinkByDiscordUser(store, target.id);
    if (!link) {
      await replySafely(
        interaction,
        ephemeralMessage(`**@${escapeMarkdown(target.username)}** is not linked to a Roblox account.`),
        log,
      );
      return;
    }

    const unix = unixSeconds(link.linkedAt);
    const embed = new EmbedBuilder()
      .setColor(COLORS.brand)
      .setTitle(`Roblox account of @${escapeMarkdown(target.username)}`)
      .setURL(robloxProfileUrl(link.robloxUserId))
      .setDescription(`[View Roblox profile](${robloxProfileUrl(link.robloxUserId)})`)
      .addFields(
        { name: 'Roblox username', value: escapeMarkdown(link.robloxUsername), inline: true },
        { name: 'Roblox User ID', value: `\`${link.robloxUserId}\``, inline: true },
        { name: 'Discord user', value: `<@${target.id}>`, inline: true },
        { name: 'Linked since', value: `<t:${unix}:F> (<t:${unix}:R>)` },
      );

    await replySafely(interaction, ephemeralEmbed(embed), log);
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
