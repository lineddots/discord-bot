import type { ButtonInteraction } from 'discord.js';
import { LinkError, errorToLog, resolveAppeal } from '@linkbot/shared';
import { ephemeralMessage } from './commands/ui.js';
import { logger } from './logger.js';
import { store } from './store.js';
import {
  buildAppealComponents,
  buildAppealEmbed,
  notifyReporterByDm,
  requireSupportStaff,
} from './support.js';

const log = logger.child('support');

const APPEAL_BUTTON = /^support:appeal:(approve|deny):([0-9a-f-]{36})$/;

/** Handle Approve / Deny buttons on ban appeal posts in the support channel. */
export async function handleSupportButton(interaction: ButtonInteraction): Promise<void> {
  const match = APPEAL_BUTTON.exec(interaction.customId);
  if (!match) return;

  const decision = match[1] === 'approve' ? 'APPROVE' : 'DENY';
  const reportId = match[2]!;

  try {
    requireSupportStaff(interaction);

    const { report } = await resolveAppeal(store, {
      reportId,
      decision,
      resolvedByDiscordUserId: interaction.user.id,
    });

    await interaction.update({
      embeds: [buildAppealEmbed(report)],
      components: buildAppealComponents(report),
    });

    const approved = decision === 'APPROVE';
    const robloxLabel = report.robloxUsername ?? report.robloxUserId ?? 'your Roblox account';
    const content = approved
      ? `Your ban appeal was approved. The ban on Roblox account ${robloxLabel} is lifted. You can play again.`
      : `Your ban appeal was denied. Staff reviewed your appeal and kept the ban on Roblox account ${robloxLabel}.`;
    void notifyReporterByDm(interaction.client, report, content, log);

    log.info('Appeal resolved', { reportId, decision, staffUserId: interaction.user.id });
  } catch (error) {
    const message = error instanceof LinkError ? error.message : 'Something went wrong. Try again later.';
    if (!(error instanceof LinkError)) log.error('Support button failed', errorToLog(error));

    try {
      const payload = ephemeralMessage(message);
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(payload);
      } else {
        await interaction.reply(payload);
      }
    } catch {
      // The interaction is no longer valid; nothing else to do.
    }
  }
}
