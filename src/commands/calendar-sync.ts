import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { logger } from '../shared/logger.js';
import { MoodleCalendarSyncService } from '../calendar/services/moodle-sync.service.js';
import { FileCalendarSourceAdapter } from '../calendar/adapters/file-calendar-source.js';
import { UrlCalendarSourceAdapter, redactSensitiveUrl } from '../calendar/adapters/url-calendar-source.js';
import { formatIstDateTime } from '../scheduling/timezone.js';
import type { CalendarSourceAdapter, CalendarSyncResult } from '../calendar/types.js';

export const calendarSyncDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('calendar-sync')
  .setDescription('Moodle calendar synchronization and preview for staff')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('preview')
      .setDescription('Preview synchronization diff without making database modifications')
      .addAttachmentOption((opt) =>
        opt
          .setName('file')
          .setDescription('Moodle calendar .ics export file to preview')
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('feed_url')
          .setDescription('Moodle calendar feed HTTPS URL to preview')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('import_file')
      .setDescription('Import and synchronize calendar events from an attached .ics file')
      .addAttachmentOption((opt) =>
        opt
          .setName('file')
          .setDescription('Moodle calendar .ics export file to import')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('sync_feed')
      .setDescription('Synchronize calendar events from configured or provided Moodle feed URL')
      .addStringOption((opt) =>
        opt
          .setName('feed_url')
          .setDescription('Optional override Moodle calendar feed HTTPS URL')
          .setRequired(false),
      ),
  );

export const handleCalendarSync: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 1. Enforce verified staff authorization before any deferral or work
  checkStaffAuthorization(interaction);

  // 2. Promptly defer ephemeral response
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const subcommand = interaction.options.getSubcommand();
  const pool = getPool();
  const syncService = new MoodleCalendarSyncService(pool);

  try {
    let adapter: CalendarSourceAdapter;
    let isDryRun = false;

    if (subcommand === 'preview') {
      isDryRun = true;
      const fileAttachment = interaction.options.getAttachment('file');
      const feedUrl = interaction.options.getString('feed_url')?.trim();

      if (fileAttachment) {
        const response = await fetch(fileAttachment.url);
        if (!response.ok) {
          throw new Error(`Failed to download attached .ics file: HTTP ${response.status}`);
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        adapter = FileCalendarSourceAdapter.fromBuffer(buffer, fileAttachment.name);
      } else if (feedUrl) {
        adapter = new UrlCalendarSourceAdapter(feedUrl);
      } else {
        // Fall back to configured feed URL in database or env
        const syncRepo = (syncService as unknown as { syncRepo: { getGuildSyncConfig: (id: string) => Promise<{ moodleCalendarFeedUrl: string | null } | null> } }).syncRepo;
        const config = await syncRepo.getGuildSyncConfig(interaction.guildId);
        const configuredUrl = config?.moodleCalendarFeedUrl ?? process.env.MOODLE_CALENDAR_FEED_URL;
        if (!configuredUrl) {
          await interaction.editReply({
            content:
              '⚠️ No calendar file or feed URL provided. Please attach an `.ics` file or configure a Moodle calendar feed URL.',
          });
          return;
        }
        adapter = new UrlCalendarSourceAdapter(configuredUrl);
      }
    } else if (subcommand === 'import_file') {
      isDryRun = false;
      const fileAttachment = interaction.options.getAttachment('file', true);
      const response = await fetch(fileAttachment.url);
      if (!response.ok) {
        throw new Error(`Failed to download attached .ics file: HTTP ${response.status}`);
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      adapter = FileCalendarSourceAdapter.fromBuffer(buffer, fileAttachment.name);
    } else if (subcommand === 'sync_feed') {
      isDryRun = false;
      const feedUrl = interaction.options.getString('feed_url')?.trim();
      if (feedUrl) {
        adapter = new UrlCalendarSourceAdapter(feedUrl);
      } else {
        const syncRepo = (syncService as unknown as { syncRepo: { getGuildSyncConfig: (id: string) => Promise<{ moodleCalendarFeedUrl: string | null } | null> } }).syncRepo;
        const config = await syncRepo.getGuildSyncConfig(interaction.guildId);
        const configuredUrl = config?.moodleCalendarFeedUrl ?? process.env.MOODLE_CALENDAR_FEED_URL;
        if (!configuredUrl) {
          await interaction.editReply({
            content:
              '⚠️ No Moodle calendar feed URL configured. Please provide a `feed_url` parameter or configure the feed URL in server settings.',
          });
          return;
        }
        adapter = new UrlCalendarSourceAdapter(configuredUrl);
      }
    } else {
      await interaction.editReply({ content: `Unknown subcommand: ${subcommand}` });
      return;
    }

    const result: CalendarSyncResult = await syncService.syncCalendar(adapter, {
      guildId: interaction.guildId,
      isDryRun,
      isFullSnapshot: subcommand === 'sync_feed',
      reconcileMissing: false, // Snapshot completeness cannot be proven; missing reconciliation disabled
      actorId: interaction.user.id,
    });

    // Build user-facing response embed
    const embed = formatSyncResultEmbed(result, isDryRun);
    await interaction.editReply({ embeds: [embed] });
  } catch (err) {
    const rawErrorMsg = err instanceof Error ? err.message : String(err);
    const errorMsg = redactSensitiveUrl(rawErrorMsg);
    logger.error('Calendar sync command failed', {
      error: errorMsg,
      subcommand,
      guildId: interaction.guildId,
      userId: interaction.user.id,
    });

    await interaction.editReply({
      content: `❌ **Calendar synchronization failed:** ${errorMsg}`,
    });
  }
};

function formatSyncResultEmbed(result: CalendarSyncResult, isDryRun: boolean): EmbedBuilder {
  const isSuccess = result.status === 'success';
  const color = isDryRun ? 0x3498db : isSuccess ? 0x2ecc71 : 0xe74c3c;
  const title = isDryRun
    ? '📅 Moodle Calendar Sync — Preview (Dry-Run)'
    : '📅 Moodle Calendar Sync — Execution Summary';

  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor(color)
    .setDescription(
      isDryRun
        ? '💡 *Previewing proposed changes. No database rows were modified or created.*'
        : '✅ *Moodle calendar reconciled with academic scheduling system.*',
    )
    .addFields(
      {
        name: '📊 Metrics',
        value: [
          `• **Parsed:** ${result.totalParsed}`,
          `• ➕ **Created:** ${result.createdCount}`,
          `• 🔄 **Updated:** ${result.updatedCount}`,
          `• ⏹️ **Unchanged:** ${result.unchangedCount}`,
          `• 🗑️ **Cancelled:** ${result.cancelledCount}`,
          `• ⚠️ **Rejected:** ${result.rejectedCount}`,
          `• 📢 **Announcements Queued:** ${result.announcementsQueuedCount}`,
        ].join('\n'),
        inline: false,
      },
      {
        name: '⏱️ Duration & Mode',
        value: `• **Mode:** ${result.isFullSnapshot ? 'Full Snapshot' : 'Incremental'}\n• **Duration:** ${result.durationMs}ms`,
        inline: true,
      },
    );

  // Sample actions / changes
  const interestingEvents = result.details.filter((e) => e.action !== 'unchanged');
  if (interestingEvents.length > 0) {
    const sample = interestingEvents.slice(0, 8);
    const lines = sample.map((e) => {
      const tag = e.action.toUpperCase();
      const subject = e.subjectCode ? `\`${e.subjectCode}\` ` : '';
      const timeStr = e.startTime ? formatIstDateTime(e.startTime) : 'N/A';
      return `• **[${tag}]** ${subject}${e.summary.slice(0, 45)} (${timeStr})`;
    });

    if (interestingEvents.length > 8) {
      lines.push(`*...and ${interestingEvents.length - 8} more changes.*`);
    }

    embed.addFields({
      name: `📝 Proposed Changes (${interestingEvents.length})`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  // Sample rejections if any
  const rejectedEvents = result.details.filter((e) => e.action === 'rejected');
  if (rejectedEvents.length > 0) {
    const sample = rejectedEvents.slice(0, 5);
    const lines = sample.map((e) => {
      const reason = e.reason ? ` — *${e.reason}*` : '';
      return `• ${e.summary.slice(0, 40)}${reason}`;
    });

    embed.addFields({
      name: `⚠️ Rejected / Ignored Events (${rejectedEvents.length})`,
      value: lines.join('\n').slice(0, 1024),
      inline: false,
    });
  }

  return embed;
}

export const calendarSyncCommand: Command = {
  data: calendarSyncDefinition,
  execute: handleCalendarSync,
};
