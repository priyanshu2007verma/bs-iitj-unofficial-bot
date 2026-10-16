import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ScheduleRepository } from '../scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { AnnouncementRepository } from '../announcements/repositories/announcement.repository.js';
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { ScheduleService } from '../scheduling/services/schedule.service.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import {
  isValidDateString,
  isValidTimeString,
  parseIstDateTime,
  formatIstDateTime,
} from '../scheduling/timezone.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const scheduleEditDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('schedule-edit')
  .setDescription('Edit, reschedule, or cancel academic events and occurrences (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('reschedule')
      .setDescription('Reschedule a specific academic event occurrence to a new date and time')
      .addStringOption((opt) =>
        opt
          .setName('occurrence_id')
          .setDescription('The UUID of the occurrence to reschedule')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('date')
          .setDescription('New date in YYYY-MM-DD (Asia/Kolkata)')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('time')
          .setDescription('New start time in 24-hr HH:MM format IST (e.g. 14:00)')
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('duration')
          .setDescription('New duration in minutes (optional)')
          .setMinValue(5)
          .setMaxValue(1440)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Reason for rescheduling (e.g. Instructor unwell, Holiday)')
          .setMaxLength(255)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('details')
      .setDescription('Edit metadata of an academic event series or single occurrence')
      .addStringOption((opt) =>
        opt
          .setName('event_id')
          .setDescription('The UUID of the academic event series')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('occurrence_id')
          .setDescription('Specific occurrence UUID (optional, leave empty to edit entire series)')
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('New event title')
          .setMinLength(1)
          .setMaxLength(200)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('location')
          .setDescription('New classroom, lab, or physical venue')
          .setMaxLength(255)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('meet_url')
          .setDescription('New online meeting link (Google Meet / Zoom)')
          .setMaxLength(500)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('description')
          .setDescription('New description or agenda notes')
          .setMaxLength(2000)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Reason for metadata edit')
          .setMaxLength(255)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cancel')
      .setDescription('Cancel an academic event series or single occurrence')
      .addStringOption((opt) =>
        opt
          .setName('event_id')
          .setDescription('The UUID of the event series to cancel')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('occurrence_id')
          .setDescription('Specific occurrence UUID to cancel (optional)')
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('date')
          .setDescription('Specific occurrence date to cancel in YYYY-MM-DD (optional)')
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Reason for cancellation (e.g. Class dismissed, Holiday)')
          .setMaxLength(255)
          .setRequired(false),
      ),
  );

export const handleScheduleEdit: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  checkStaffAuthorization(interaction);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const subcommand = interaction.options.getSubcommand();
  const pool = getPool();
  const scheduleRepo = new ScheduleRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const announcementRepo = new AnnouncementRepository(pool);
  const guildConfigRepo = new GuildConfigRepository(pool);
  const scheduleService = new ScheduleService(
    pool,
    scheduleRepo,
    reminderRepo,
    announcementRepo,
    guildConfigRepo,
    interaction.client,
  );

  if (subcommand === 'reschedule') {
    const occurrenceId = interaction.options.getString('occurrence_id', true).trim();
    const dateStr = interaction.options.getString('date', true).trim();
    const timeStr = interaction.options.getString('time', true).trim();
    const durationMin = interaction.options.getInteger('duration') ?? undefined;
    const reason = interaction.options.getString('reason')?.trim() ?? undefined;

    if (!UUID_REGEX.test(occurrenceId)) {
      await interaction.editReply({
        content: `❌ Invalid occurrence ID format: \`${occurrenceId}\`. Must be a valid UUID.`,
      });
      return;
    }

    if (!isValidDateString(dateStr)) {
      await interaction.editReply({
        content: `❌ Invalid date format: \`${dateStr}\`. Must be \`YYYY-MM-DD\` (e.g. \`2026-10-25\`).`,
      });
      return;
    }

    if (!isValidTimeString(timeStr)) {
      await interaction.editReply({
        content: `❌ Invalid time format: \`${timeStr}\`. Must be 24-hour \`HH:MM\` (e.g. \`14:30\`).`,
      });
      return;
    }

    let newStartTime: Date;
    try {
      newStartTime = parseIstDateTime(dateStr, timeStr);
    } catch (err) {
      await interaction.editReply({
        content: `❌ Could not parse date/time: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    let newEndTime: Date | undefined;
    if (durationMin !== undefined) {
      if (durationMin <= 0) {
        await interaction.editReply({
          content: '❌ Duration must be greater than 0 minutes.',
        });
        return;
      }
      newEndTime = new Date(newStartTime.getTime() + durationMin * 60 * 1000);
    }

    try {
      const result = await scheduleService.rescheduleOccurrence({
        guildId: interaction.guildId,
        occurrenceId,
        newStartTime,
        newEndTime,
        actorId: interaction.user.id,
        reason,
        publishCorrectionNotice: true,
      });

      const embed = new EmbedBuilder()
        .setTitle('🗓️ Academic Occurrence Rescheduled')
        .setColor(0x5865f2)
        .setDescription(`Successfully rescheduled **${result.event.title}**.`)
        .addFields(
          { name: 'Event', value: result.event.title, inline: true },
          { name: 'Subject', value: result.event.subject_code || 'General', inline: true },
          { name: 'New Start Time (IST)', value: formatIstDateTime(result.occurrence.start_time), inline: false },
          {
            name: 'Reminders Reconciled',
            value: `🔄 Cancelled ${result.cancelledPendingRemindersCount} obsolete reminder(s); created/updated ${result.newRemindersCreatedCount} pending reminder(s).`,
            inline: false,
          },
          {
            name: 'Original Announcement',
            value: result.originalAnnouncementEdited
              ? '✅ Updated in channel'
              : result.originalAnnouncementEditError
                ? `⚠️ Not edited (${result.originalAnnouncementEditError})`
                : 'ℹ️ No announcement message record found to edit',
            inline: true,
          },
          {
            name: 'Correction Notice',
            value: result.correctionNoticeSent
              ? '📢 Correction notice sent to channel'
              : '⚠️ Not sent (channel not configured or permission denied)',
            inline: true,
          },
        );

      if (reason) {
        embed.addFields({ name: 'Reason', value: reason, inline: false });
      }

      embed.setFooter({ text: `Action by ${interaction.user.tag}` }).setTimestamp();
      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      await interaction.editReply({
        content: `❌ Failed to reschedule occurrence: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  if (subcommand === 'details') {
    const eventId = interaction.options.getString('event_id', true).trim();
    const occurrenceId = interaction.options.getString('occurrence_id')?.trim() ?? undefined;
    const title = interaction.options.getString('title')?.trim() ?? undefined;
    const location = interaction.options.getString('location')?.trim() ?? undefined;
    const meetUrl = interaction.options.getString('meet_url')?.trim() ?? undefined;
    const description = interaction.options.getString('description')?.trim() ?? undefined;
    const reason = interaction.options.getString('reason')?.trim() ?? undefined;

    if (!UUID_REGEX.test(eventId)) {
      await interaction.editReply({
        content: `❌ Invalid event ID format: \`${eventId}\`. Must be a valid UUID.`,
      });
      return;
    }

    if (occurrenceId && !UUID_REGEX.test(occurrenceId)) {
      await interaction.editReply({
        content: `❌ Invalid occurrence ID format: \`${occurrenceId}\`. Must be a valid UUID.`,
      });
      return;
    }

    if (
      title === undefined &&
      location === undefined &&
      meetUrl === undefined &&
      description === undefined
    ) {
      await interaction.editReply({
        content:
          '❌ At least one field to update (`title`, `location`, `meet_url`, or `description`) must be provided.',
      });
      return;
    }

    try {
      const result = await scheduleService.editSchedule({
        guildId: interaction.guildId,
        eventId,
        occurrenceId,
        title,
        location,
        meetUrl,
        description,
        actorId: interaction.user.id,
        reason,
      });

      const embed = new EmbedBuilder()
        .setTitle('✏️ Academic Schedule Details Updated')
        .setColor(0x57f287)
        .setDescription(
          occurrenceId
            ? `Successfully updated occurrence details for **${result.event.title}**.`
            : `Successfully updated event series details for **${result.event.title}**.`,
        )
        .addFields(
          { name: 'Event ID', value: `\`${result.event.id}\``, inline: true },
          { name: 'Subject', value: result.event.subject_code || 'General', inline: true },
        );

      if (title) embed.addFields({ name: 'New Title', value: title, inline: false });
      if (location) embed.addFields({ name: 'New Location', value: location, inline: true });
      if (meetUrl) embed.addFields({ name: 'New Meeting Link', value: meetUrl, inline: true });
      if (description) embed.addFields({ name: 'New Description', value: description, inline: false });
      if (reason) embed.addFields({ name: 'Reason', value: reason, inline: false });

      embed.setFooter({ text: `Action by ${interaction.user.tag}` }).setTimestamp();
      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      await interaction.editReply({
        content: `❌ Failed to update schedule details: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  if (subcommand === 'cancel') {
    const eventId = interaction.options.getString('event_id', true).trim();
    const occurrenceId = interaction.options.getString('occurrence_id')?.trim() ?? undefined;
    const dateStr = interaction.options.getString('date')?.trim() ?? undefined;
    const reason = interaction.options.getString('reason')?.trim() ?? undefined;

    if (!UUID_REGEX.test(eventId)) {
      await interaction.editReply({
        content: `❌ Invalid event ID format: \`${eventId}\`. Must be a valid UUID.`,
      });
      return;
    }

    if (occurrenceId && !UUID_REGEX.test(occurrenceId)) {
      await interaction.editReply({
        content: `❌ Invalid occurrence ID format: \`${occurrenceId}\`. Must be a valid UUID.`,
      });
      return;
    }

    if (dateStr && !isValidDateString(dateStr)) {
      await interaction.editReply({
        content: `❌ Invalid date format: \`${dateStr}\`. Must be \`YYYY-MM-DD\`.`,
      });
      return;
    }

    const event = await scheduleRepo.getEventById(interaction.guildId, eventId);
    if (!event) {
      await interaction.editReply({
        content: `❌ Event with ID \`${eventId}\` was not found in this server.`,
      });
      return;
    }

    const targetSpecifier = occurrenceId || dateStr;

    try {
      const { cancelledSeries, cancelledOccurrence } = await scheduleService.cancelSchedule(
        interaction.guildId,
        eventId,
        targetSpecifier,
        reason,
        interaction.user.id,
      );

      const embed = new EmbedBuilder();
      if (targetSpecifier) {
        if (!cancelledOccurrence) {
          await interaction.editReply({
            content: occurrenceId
              ? `❌ Occurrence with ID \`${occurrenceId}\` was not found for event \`${event.title}\`.`
              : `❌ No scheduled occurrence of event \`${event.title}\` found on date \`${dateStr}\`.`,
          });
          return;
        }
        embed
          .setTitle('🚫 Schedule Occurrence Cancelled')
          .setColor(0xff9900)
          .setDescription(
            `The specified occurrence for **${event.title}** has been cancelled.`,
          )
          .addFields(
            { name: 'Event', value: event.title, inline: true },
            {
              name: occurrenceId ? 'Occurrence ID' : 'Date',
              value: occurrenceId ? `\`${occurrenceId}\`` : dateStr!,
              inline: true,
            },
          );
        if (reason) embed.addFields({ name: 'Reason', value: reason });
      } else {
        if (!cancelledSeries) {
          await interaction.editReply({
            content: `❌ Failed to cancel event series \`${eventId}\`.`,
          });
          return;
        }
        embed
          .setTitle('🗑️ Event Series Deactivated')
          .setColor(0xed4245)
          .setDescription(
            `The entire event series **${event.title}** has been deactivated. No future reminders will fire.`,
          )
          .addFields({ name: 'Event ID', value: `\`${event.id}\``, inline: true });
        if (reason) embed.addFields({ name: 'Reason', value: reason });
      }

      embed.setFooter({ text: `Action by ${interaction.user.tag}` }).setTimestamp();
      await interaction.editReply({ embeds: [embed] });
    } catch (err) {
      await interaction.editReply({
        content: `❌ Failed to cancel schedule: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  await interaction.editReply({
    content: `❌ Unknown subcommand: \`${subcommand}\`.`,
  });
};

export const scheduleEditCommand: Command = {
  data: scheduleEditDefinition,
  execute: handleScheduleEdit,
};
