import { SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { logger } from '../logger.js';
import {
  buildSupportPanelComponents,
  buildSupportPanelEmbed,
  getSupportChannel,
  getSupportChannelId,
  requireSupportStaff,
} from '../support.js';
import { ephemeralMessage, replySafely, replyWithError } from './ui.js';

const log = logger.child('support-panel');

export const data = new SlashCommandBuilder()
  .setName('support-panel')
  .setDescription('Post the support ticket panel in the support channel (support staff only)');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  try {
    requireSupportStaff(interaction);
    const channel = await getSupportChannel(interaction.client, log);
    await channel.send({
      embeds: [buildSupportPanelEmbed()],
      components: buildSupportPanelComponents(),
      allowedMentions: { parse: [] },
    });

    const channelId = channel.id ?? getSupportChannelId();
    await replySafely(
      interaction,
      ephemeralMessage(channelId ? `Support panel posted in <#${channelId}>.` : 'Support panel posted.'),
      log,
    );
    log.info('Posted support panel', { staffUserId: interaction.user.id });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
