import { EmbedBuilder, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { createCodeForDiscordLink } from '@linkbot/shared';
import { store } from '../store.js';
import { linkCodeLimiter } from '../limiters.js';
import { logger } from '../logger.js';
import { pendingLinks } from '../pendingLinks.js';
import { COLORS, ephemeralEmbed, ephemeralMessage, replySafely, replyWithError } from './ui.js';

const log = logger.child('link');

export const data = new SlashCommandBuilder()
  .setName('link')
  .setDescription('Generate a code to link your Roblox account from inside the game');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const limit = linkCodeLimiter.consume(`discord:${interaction.user.id}`);
  if (!limit.allowed) {
    await replySafely(
      interaction,
      ephemeralMessage(`Too many linking codes requested. Try again in ${limit.retryAfterSeconds} seconds.`),
      log,
    );
    return;
  }

  try {
    const created = await createCodeForDiscordLink(store, {
      discordUserId: interaction.user.id,
      discordUsername: interaction.user.username,
    });
    const expiresUnix = Math.floor(created.expiresAt.getTime() / 1000);

    const embed = new EmbedBuilder()
      .setColor(COLORS.brand)
      .setTitle('Link your Roblox account')
      .setDescription(
        'Join the Roblox game and open the **Account Link** panel. Enter the code below under **I have a code from Discord**.',
      )
      .addFields(
        { name: 'Your code', value: `\`\`\`\n${created.code}\n\`\`\`` },
        { name: 'Expires', value: `<t:${expiresUnix}:R> (<t:${expiresUnix}:T>)` },
      )
      .setFooter({ text: 'One use only. This code is tied to your Discord account.' });

    await interaction.reply(ephemeralEmbed(embed));
    // Keep the reply so the bot can edit it when the Roblox game completes the link.
    pendingLinks.register(interaction.user.id, interaction);
    log.info('Issued Discord -> Roblox code', { discordUserId: interaction.user.id });
  } catch (error) {
    await replyWithError(interaction, error, log);
  }
}
