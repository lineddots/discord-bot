import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  type Client,
  type MessageCreateOptions,
} from 'discord.js';
import { LinkError, errorToLog, type Logger, type StoredReport } from '@linkbot/shared';
import { COLORS, escapeMarkdown, robloxProfileUrl, unixSeconds } from './commands/ui.js';

const SNOWFLAKE = /^\d{17,20}$/;

/** Support channel from the environment. Null when unset or malformed. */
export function getSupportChannelId(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.SUPPORT_CHANNEL_ID?.trim();
  return value && SNOWFLAKE.test(value) ? value : null;
}

/** Optional role that can handle appeals and bans, besides Discord moderators. */
export function getSupportStaffRoleId(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.SUPPORT_STAFF_ROLE_ID?.trim();
  return value && SNOWFLAKE.test(value) ? value : null;
}

/** The part of a text channel that report commands need. */
export interface SupportChannel {
  isTextBased(): boolean;
  isDMBased?(): boolean;
  send(options: MessageCreateOptions): Promise<unknown>;
}

export async function getSupportChannel(client: Client, logger?: Logger): Promise<SupportChannel> {
  const channelId = getSupportChannelId();
  if (!channelId) throw new LinkError('SUPPORT_NOT_CONFIGURED');

  let fetched: unknown;
  try {
    fetched = await client.channels.fetch(channelId);
  } catch (error) {
    logger?.warn('Could not fetch the support channel', errorToLog(error));
    throw new LinkError('INVALID_INPUT', {
      message: 'Could not find the support channel. Ask an admin to check SUPPORT_CHANNEL_ID.',
    });
  }

  const channel = fetched as Partial<SupportChannel> | null;
  if (
    !channel ||
    typeof channel.isTextBased !== 'function' ||
    !channel.isTextBased() ||
    typeof channel.send !== 'function' ||
    (typeof channel.isDMBased === 'function' && channel.isDMBased())
  ) {
    throw new LinkError('INVALID_INPUT', {
      message: 'SUPPORT_CHANNEL_ID is not a text channel the bot can post in.',
    });
  }
  return channel as SupportChannel;
}

interface StaffInteractionLike {
  memberPermissions?: { has(flag: bigint): boolean } | null;
  member?: {
    roles?: string[] | { cache?: { has(id: string): boolean } };
  } | null;
}

/** A server moderator or a member with SUPPORT_STAFF_ROLE_ID. */
export function isSupportStaff(interaction: StaffInteractionLike): boolean {
  const permissions = interaction.memberPermissions;
  if (permissions?.has(PermissionFlagsBits.ManageMessages) || permissions?.has(PermissionFlagsBits.ManageGuild)) {
    return true;
  }

  const roleId = getSupportStaffRoleId();
  if (!roleId) return false;

  const roles = interaction.member?.roles;
  if (!roles) return false;
  if (Array.isArray(roles)) return roles.includes(roleId);
  return roles.cache?.has(roleId) ?? false;
}

export function requireSupportStaff(interaction: StaffInteractionLike): void {
  if (!isSupportStaff(interaction)) {
    throw new LinkError('FORBIDDEN', { message: 'Only support staff can do that.' });
  }
}

function discordReporter(report: StoredReport): string {
  const name = report.discordUsername ? ` (@${escapeMarkdown(report.discordUsername)})` : '';
  return `<@${report.discordUserId}>${name}`;
}

function addReportFooter(embed: EmbedBuilder, report: StoredReport): EmbedBuilder {
  return embed.setFooter({ text: `Report ID: ${report.id}` }).setTimestamp(new Date(report.createdAt));
}

export function buildBugReportEmbed(report: StoredReport): EmbedBuilder {
  return addReportFooter(
    new EmbedBuilder()
      .setColor(COLORS.brand)
      .setTitle('Bug report')
      .setDescription(report.details)
      .addFields(
        { name: 'Reporter', value: discordReporter(report), inline: true },
        { name: 'Report ID', value: `\`${report.id}\``, inline: true },
      ),
    report,
  );
}

export function buildPlayerReportEmbed(report: StoredReport, lastSeenAt: string): EmbedBuilder {
  const username = report.robloxUsername ?? 'Unknown';
  const userId = report.robloxUserId ?? 'Unknown';
  const lastSeenUnix = unixSeconds(lastSeenAt);
  return addReportFooter(
    new EmbedBuilder()
      .setColor(COLORS.warning)
      .setTitle('Player report')
      .setDescription(report.details)
      .addFields(
        { name: 'Reporter', value: discordReporter(report), inline: true },
        {
          name: 'Reported player',
          value: `[${escapeMarkdown(username)}](${robloxProfileUrl(userId)})`,
          inline: true,
        },
        { name: 'Roblox User ID', value: `\`${userId}\``, inline: true },
        { name: 'Played the game', value: `Yes. Last seen <t:${lastSeenUnix}:R>.`, inline: true },
      ),
    report,
  );
}

export function buildAppealEmbed(report: StoredReport): EmbedBuilder {
  const username = report.robloxUsername ?? 'Unknown';
  const userId = report.robloxUserId ?? 'Unknown';
  const statusText =
    report.status === 'APPROVED'
      ? 'Approved (ban lifted)'
      : report.status === 'DENIED'
        ? 'Denied'
        : 'Open';

  const embed = addReportFooter(
    new EmbedBuilder()
      .setColor(report.status === 'OPEN' ? COLORS.warning : report.status === 'APPROVED' ? COLORS.success : COLORS.error)
      .setTitle('Ban appeal')
      .setDescription(report.details)
      .addFields(
        { name: 'Discord user', value: discordReporter(report), inline: true },
        {
          name: 'Roblox account',
          value: `[${escapeMarkdown(username)}](${robloxProfileUrl(userId)})`,
          inline: true,
        },
        { name: 'Roblox User ID', value: `\`${userId}\``, inline: true },
        { name: 'Ban reason', value: report.banReason ?? 'Not recorded' },
        { name: 'Appeal reason', value: report.details },
        { name: 'Status', value: statusText, inline: true },
      ),
    report,
  );

  if (report.resolvedAt) {
    const resolvedUnix = unixSeconds(report.resolvedAt);
    embed.addFields(
      {
        name: 'Handled by',
        value: report.resolvedByDiscordUserId ? `<@${report.resolvedByDiscordUserId}>` : 'Unknown',
        inline: true,
      },
      { name: 'Handled at', value: `<t:${resolvedUnix}:F>`, inline: true },
    );
  }

  return embed;
}

export function buildAppealComponents(report: StoredReport): ActionRowBuilder<ButtonBuilder>[] {
  if (report.status !== 'OPEN') return [];
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`support:appeal:approve:${report.id}`)
      .setLabel('Approve appeal')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`support:appeal:deny:${report.id}`)
      .setLabel('Deny appeal')
      .setStyle(ButtonStyle.Danger),
  );
  return [row];
}

/** Best-effort DM so the reporter learns the decision. Closed DMs are ignored. */
export async function notifyReporterByDm(
  client: Pick<Client, 'users'>,
  report: StoredReport,
  content: string,
  logger: Logger,
): Promise<void> {
  try {
    const user = await client.users.fetch(report.discordUserId);
    await user.send({ content, allowedMentions: { parse: [] } });
  } catch (error) {
    const code = (error as { code?: number } | null)?.code;
    if (code === 50007) {
      logger.info('Support decision DM not sent: the user has direct messages closed', {
        discordUserId: report.discordUserId,
      });
      return;
    }
    logger.warn('Could not send support decision DM', {
      discordUserId: report.discordUserId,
      ...errorToLog(error),
    });
  }
}
