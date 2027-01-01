import {
  ActionRowBuilder,
  ChannelType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type EmbedBuilder,
  type ModalSubmitInteraction,
} from 'discord.js';
import {
  LinkError,
  createBanAppeal,
  createBugReport,
  createPlayerReport,
  errorToLog,
  getReportById,
  resolveAppeal,
  type StoredReport,
} from '@linkbot/shared';
import { ephemeralMessage } from './commands/ui.js';
import { logger } from './logger.js';
import { store } from './store.js';
import {
  buildAppealComponents,
  buildAppealEmbed,
  buildBugReportEmbed,
  buildPlayerReportEmbed,
  buildTicketComponents,
  getSupportChannel,
  getSupportStaffRoleId,
  isSupportStaff,
  notifyReporterByDm,
  requireSupportStaff,
  type SupportChannel,
} from './support.js';

const log = logger.child('support');

const APPEAL_BUTTON = /^support:appeal:(approve|deny):([0-9a-f-]{36})$/;
const NEW_TICKET_BUTTON = /^support:new:(bug|player|appeal)$/;
const MODAL_SUBMIT = /^support:modal:(bug|player|appeal)$/;
const CLOSE_TICKET_BUTTON = /^support:ticket:close:([0-9a-f-]{36})$/;

type TicketKind = 'bug' | 'player' | 'appeal';

interface ReplyCapable {
  deferred: boolean;
  replied: boolean;
  reply(options: unknown): Promise<unknown>;
  followUp(options: unknown): Promise<unknown>;
  editReply(options: unknown): Promise<unknown>;
}

async function replyWithError(interaction: ButtonInteraction | ModalSubmitInteraction, error: unknown): Promise<void> {
  const message = error instanceof LinkError ? error.message : 'Something went wrong. Try again later.';
  if (!(error instanceof LinkError)) log.error('Support interaction failed', errorToLog(error));

  const target = interaction as unknown as ReplyCapable;
  try {
    if (target.deferred) {
      await target.editReply({ content: message, allowedMentions: { parse: [] } });
    } else if (target.replied) {
      await target.followUp(ephemeralMessage(message));
    } else {
      await target.reply(ephemeralMessage(message));
    }
  } catch {
    // The interaction is no longer valid; nothing else to do.
  }
}

function ticketName(report: StoredReport): string {
  const base = report.type === 'BUG' ? 'bug' : report.type === 'PLAYER' ? 'player-report' : 'ban-appeal';
  const who = (report.type === 'PLAYER' ? report.robloxUsername : report.discordUsername) ?? '';
  const clean = who
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base}${clean ? `-${clean}` : ''}`.slice(0, 100);
}

/**
 * Create a new private text channel for the ticket in the same category as
 * the support channel. If channel creation fails, post in the support channel.
 */
async function postTicket(
  channel: SupportChannel,
  report: StoredReport,
  embed: EmbedBuilder,
  botUserId?: string,
): Promise<string | null> {
  let target: { send: SupportChannel['send'] } = channel;
  let ticketChannelId: string | null = null;

  const guild = channel.guild;
  if (guild?.channels?.create) {
    try {
      const everyoneId = guild.roles?.everyone?.id ?? guild.id ?? '';
      const overwrites: { id: string; allow?: bigint[]; deny?: bigint[] }[] = [];

      // Private ticket channel: only the reporter, the bot and ticket staff can see it.
      if (everyoneId) overwrites.push({ id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] });
      overwrites.push({
        id: report.discordUserId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
        ],
      });
      if (botUserId) {
        overwrites.push({
          id: botUserId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ManageChannels,
          ],
        });
      }
      const staffRoleId = getSupportStaffRoleId();
      if (staffRoleId) {
        overwrites.push({
          id: staffRoleId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.ManageMessages,
          ],
        });
      }

      const created = await guild.channels.create({
        name: ticketName(report),
        type: ChannelType.GuildText,
        parent: channel.parentId ?? undefined,
        permissionOverwrites: overwrites,
        reason: `Support ticket ${report.id}`,
      });
      ticketChannelId = created.id;
      target = created;
    } catch (error) {
      log.warn('Could not create support ticket channel; posting in the support channel', errorToLog(error));
      target = channel;
      ticketChannelId = null;
    }
  }

  await target.send({
    embeds: [embed],
    components: buildTicketComponents(report),
    allowedMentions: { parse: [] },
  });
  return ticketChannelId;
}

function openTicketModal(interaction: ButtonInteraction, kind: TicketKind): Promise<void> {
  const modal = new ModalBuilder().setCustomId(`support:modal:${kind}`);

  if (kind === 'bug') {
    modal.setTitle('Report a bug');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('details')
          .setLabel('What went wrong?')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('Describe the bug and what you were doing.')
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );
  } else if (kind === 'player') {
    modal.setTitle('Report a player');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('player')
          .setLabel('Roblox username or User ID')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(50)
          .setRequired(true),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('What did the player do?')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );
  } else {
    modal.setTitle('Ban appeal');
    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Why should the ban be removed?')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('Link your Roblox account first with /link or /verify.')
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );
  }

  return interaction.showModal(modal);
}

async function closeTicket(interaction: ButtonInteraction, reportId: string): Promise<void> {
  const report = await getReportById(store, reportId);
  if (!report) throw new LinkError('INVALID_INPUT', { message: 'Ticket not found.' });
  if (!isSupportStaff(interaction) && interaction.user.id !== report.discordUserId) {
    throw new LinkError('FORBIDDEN', { message: 'Only support staff or the ticket owner can close this ticket.' });
  }

  const channel = interaction.channel as unknown as {
    isThread?: () => boolean;
    delete?: (reason?: string) => Promise<unknown>;
    setLocked?: (locked: boolean) => Promise<unknown>;
    setArchived?: (archived: boolean) => Promise<unknown>;
  } | null;

  if (channel?.isThread?.()) {
    await interaction.reply(ephemeralMessage('Ticket closed.'));
    try {
      await channel.setLocked?.(true);
    } catch (error) {
      log.warn('Could not lock the ticket thread', errorToLog(error));
    }
    try {
      await channel.setArchived?.(true);
    } catch (error) {
      log.warn('Could not archive the ticket thread', errorToLog(error));
    }
    return;
  }

  await interaction.reply(ephemeralMessage('Ticket closed. This channel is deleted in 5 seconds.'));
  if (channel?.delete) {
    const ticketChannel = channel;
    const timer = setTimeout(() => {
      void ticketChannel.delete?.(`Ticket closed by ${interaction.user.username}`)?.catch((error: unknown) => {
        log.warn('Could not delete the ticket channel', errorToLog(error));
      });
    }, 5000);
    timer.unref?.();
  }
}

async function handleAppealDecision(interaction: ButtonInteraction, decision: 'APPROVE' | 'DENY', reportId: string): Promise<void> {
  requireSupportStaff(interaction);

  const { report } = await resolveAppeal(store, {
    reportId,
    decision,
    resolvedByDiscordUserId: interaction.user.id,
  });

  // Ticket messages have a Close ticket button. Keep it after the decision.
  const message = (interaction as unknown as {
    message?: { components?: { components?: { customId?: string; custom_id?: string }[] }[] };
  }).message;
  const hasCloseButton = (message?.components ?? []).some((row) =>
    (row.components ?? []).some((component) =>
      (component.customId ?? component.custom_id ?? '').startsWith('support:ticket:close:'),
    ),
  );

  await interaction.update({
    embeds: [buildAppealEmbed(report)],
    components: hasCloseButton ? buildTicketComponents(report) : buildAppealComponents(report),
  });

  const approved = decision === 'APPROVE';
  const robloxLabel = report.robloxUsername ?? report.robloxUserId ?? 'your Roblox account';
  const content = approved
    ? `Your ban appeal was approved. The ban on Roblox account ${robloxLabel} is lifted. You can play again.`
    : `Your ban appeal was denied. Staff reviewed your appeal and kept the ban on Roblox account ${robloxLabel}.`;
  void notifyReporterByDm(interaction.client, report, content, log);

  log.info('Appeal resolved', { reportId, decision, staffUserId: interaction.user.id });
}

/** Handle panel buttons, appeal buttons and ticket Close buttons. */
export async function handleSupportButton(interaction: ButtonInteraction): Promise<void> {
  try {
    const appeal = APPEAL_BUTTON.exec(interaction.customId);
    if (appeal) {
      await handleAppealDecision(interaction, appeal[1] === 'approve' ? 'APPROVE' : 'DENY', appeal[2]!);
      return;
    }

    const newTicket = NEW_TICKET_BUTTON.exec(interaction.customId);
    if (newTicket) {
      await openTicketModal(interaction, newTicket[1] as TicketKind);
      return;
    }

    const close = CLOSE_TICKET_BUTTON.exec(interaction.customId);
    if (close) {
      await closeTicket(interaction, close[1]!);
    }
  } catch (error) {
    await replyWithError(interaction, error);
  }
}

/** Handle the ticket forms opened from the support panel buttons. */
export async function handleSupportModal(interaction: ModalSubmitInteraction): Promise<void> {
  const match = MODAL_SUBMIT.exec(interaction.customId);
  if (!match) return;

  const kind = match[1] as TicketKind;

  try {
    const fields = interaction.fields;
    let details = '';

    if (kind === 'bug') {
      details = fields.getTextInputValue('details').trim();
      if (details.length < 10) {
        throw new LinkError('INVALID_INPUT', { message: 'Add more detail to the bug report (at least 10 characters).' });
      }
    } else if (kind === 'player') {
      details = fields.getTextInputValue('reason').trim();
      if (details.length < 5) {
        throw new LinkError('INVALID_INPUT', { message: 'Add more detail to the player report (at least 5 characters).' });
      }
      if (!fields.getTextInputValue('player').trim()) {
        throw new LinkError('INVALID_INPUT', { message: 'Enter the Roblox username or User ID of the player.' });
      }
    } else {
      details = fields.getTextInputValue('reason').trim();
      if (details.length < 10) {
        throw new LinkError('INVALID_INPUT', { message: 'Explain your appeal with at least 10 characters.' });
      }
    }

    const channel = await getSupportChannel(interaction.client, log);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const base = {
      discordUserId: interaction.user.id,
      discordUsername: interaction.user.username,
      details,
    };

    let report: StoredReport;
    let embed: EmbedBuilder;

    if (kind === 'bug') {
      report = await createBugReport(store, base);
      embed = buildBugReportEmbed(report);
      log.info('Created bug ticket', { reportId: report.id, discordUserId: interaction.user.id });
    } else if (kind === 'player') {
      const player = fields.getTextInputValue('player').trim();
      const created = await createPlayerReport(store, { ...base, player });
      report = created.report;
      embed = buildPlayerReportEmbed(report, created.visit.lastSeenAt.toISOString());
      log.info('Created player-report ticket', {
        reportId: report.id,
        discordUserId: interaction.user.id,
        robloxUserId: report.robloxUserId,
      });
    } else {
      const created = await createBanAppeal(store, base);
      report = created.report;
      embed = buildAppealEmbed(report);
      log.info('Created ban-appeal ticket', {
        reportId: report.id,
        discordUserId: interaction.user.id,
        robloxUserId: report.robloxUserId,
      });
    }

    const botUserId = (interaction.client as unknown as { user?: { id?: string } }).user?.id;
    const ticketChannelId = await postTicket(channel, report, embed, botUserId);
    const where = ticketChannelId ? ` in <#${ticketChannelId}>` : ' in the support channel';
    await interaction.editReply({
      content: `Ticket created${where}. Staff will reply in the ticket.`,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    await replyWithError(interaction, error);
  }
}
