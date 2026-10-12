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
import { ScheduleService } from '../scheduling/services/schedule.service.js';
import { SubjectRepository } from '../academic/repositories/subject.repository.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import {
  parseIstDateTime,
  isValidDateString,
  isValidTimeString,
  formatIstDateTime,
} from '../scheduling/timezone.js';
import { EventType, RecurrenceRule } from '../scheduling/types.js';

export const classAddDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('class-add')
  .setDescription('Schedule a new class or recurring lecture (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Subject code')
      .addChoices(
        { name: 'BDA', value: 'BDA' },
        { name: 'LANA', value: 'LANA' },
        { name: 'ATA', value: 'ATA' },
        { name: 'FSP', value: 'FSP' },
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('title')
      .setDescription('Class title (e.g. "Week 3 Linear Algebra Lecture")')
      .setMinLength(3)
      .setMaxLength(150)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('start_date')
      .setDescription('First class date in YYYY-MM-DD (e.g. 2026-10-15)')
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('time')
      .setDescription('Class time in 24-hr HH:MM format IST (e.g. 10:00)')
      .setRequired(true),
  )
  .addIntegerOption((opt) =>
    opt
      .setName('duration')
      .setDescription('Duration in minutes (e.g. 60 or 90)')
      .setMinValue(15)
      .setMaxValue(480)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('recurring')
      .setDescription('Recurrence frequency')
      .addChoices(
        { name: 'None (One-time)', value: 'none' },
        { name: 'Weekly', value: 'weekly' },
        { name: 'Bi-weekly (Every 2 weeks)', value: 'biweekly' },
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('type')
      .setDescription('Class type')
      .addChoices(
        { name: 'Lecture', value: 'lecture' },
        { name: 'Tutorial', value: 'tutorial' },
        { name: 'Practical / Lab', value: 'practical' },
      )
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('meet_url')
      .setDescription('Online meeting URL (Google Meet / Zoom)')
      .setMaxLength(2048)
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('location')
      .setDescription('Physical room or venue (e.g. "Lecture Hall 2")')
      .setMaxLength(100)
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('description')
      .setDescription('Optional description or agenda')
      .setMaxLength(1000)
      .setRequired(false),
  )
  .addRoleOption((opt) =>
    opt
      .setName('role')
      .setDescription('Optional role to mention in reminder announcements')
      .setRequired(false),
  );

export const handleClassAdd: CommandHandler = async (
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

  const subjectCode = interaction.options.getString('subject', true);
  const title = interaction.options.getString('title', true);
  const startDateStr = interaction.options.getString('start_date', true);
  const timeStr = interaction.options.getString('time', true);
  const durationMinutes = interaction.options.getInteger('duration', true);
  const recurringChoice = interaction.options.getString('recurring', true);
  const eventType = (interaction.options.getString('type') || 'lecture') as EventType;
  const meetUrl = interaction.options.getString('meet_url') ?? null;
  const location = interaction.options.getString('location') ?? null;
  const description = interaction.options.getString('description') ?? null;
  const targetRole = interaction.options.getRole('role') ?? null;

  if (!isValidDateString(startDateStr)) {
    await interaction.editReply({
      content: `❌ Invalid date format: \`${startDateStr}\`. Please use \`YYYY-MM-DD\` (e.g. 2026-10-15).`,
    });
    return;
  }
  if (!isValidTimeString(timeStr)) {
    await interaction.editReply({
      content: `❌ Invalid time format: \`${timeStr}\`. Please use 24-hour \`HH:MM\` (e.g. 10:00 or 14:30).`,
    });
    return;
  }

  const startTime = parseIstDateTime(startDateStr, timeStr);
  const endTime = new Date(startTime.getTime() + durationMinutes * 60 * 1000);

  const pool = getPool();
  const subjectRepo = new SubjectRepository(pool);
  const scheduleRepo = new ScheduleRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);

  const subject = await subjectRepo.getSubjectByCodeOrId(interaction.guildId, subjectCode);
  if (!subject) {
    await interaction.editReply({
      content: `❌ Subject \`${subjectCode}\` was not found. Please ensure subjects are initialized.`,
    });
    return;
  }

  const isRecurring = recurringChoice !== 'none';
  let recurrenceRule: RecurrenceRule | null = null;
  if (isRecurring) {
    const istDayOfWeek = new Date(startTime.getTime() + 330 * 60 * 1000).getUTCDay();
    recurrenceRule = {
      frequency: recurringChoice as 'weekly' | 'biweekly',
      daysOfWeek: [istDayOfWeek],
      interval: recurringChoice === 'biweekly' ? 2 : 1,
      time: timeStr,
      durationMinutes,
    };
  }

  const { event, occurrencesCount } = await scheduleService.createEvent({
    guild_id: interaction.guildId,
    subject_id: subject.id,
    title,
    description,
    event_type: eventType,
    is_recurring: isRecurring,
    recurrence_rule: recurrenceRule,
    start_time: startTime,
    end_time: endTime,
    location,
    meet_url: meetUrl,
    lead_time_minutes: [1440, 60], // 24h and 1h
    target_role_id: targetRole?.id ?? null,
    created_by: interaction.user.id,
  });

  const embed = new EmbedBuilder()
    .setTitle('✅ Class Scheduled Successfully')
    .setColor(0x00ae86)
    .addFields(
      { name: 'Class Title', value: event.title, inline: false },
      { name: 'Subject', value: `${subject.name} (${subject.code})`, inline: true },
      { name: 'Event Type', value: event.event_type.toUpperCase(), inline: true },
      { name: 'Start Time (IST)', value: formatIstDateTime(event.start_time), inline: false },
      { name: 'Duration', value: `${durationMinutes} minutes`, inline: true },
      {
        name: 'Recurrence',
        value: isRecurring ? recurringChoice.toUpperCase() : 'None (One-time)',
        inline: true,
      },
      { name: 'Occurrences Generated', value: `${occurrencesCount} (next 28 days)`, inline: true },
      {
        name: 'Target Role',
        value: targetRole ? `<@&${targetRole.id}>` : 'None (No role ping)',
        inline: true,
      },
      { name: 'Event ID', value: `\`${event.id}\``, inline: false },
    )
    .setFooter({ text: `Created by ${interaction.user.tag} • Lead time alerts: 24h & 1h prior` })
    .setTimestamp();

  if (meetUrl)
    embed.addFields({ name: 'Meeting URL', value: `[Join Meeting](${meetUrl})`, inline: true });
  if (location) embed.addFields({ name: 'Location', value: location, inline: true });
  if (description) embed.addFields({ name: 'Description', value: description, inline: false });

  await interaction.editReply({ embeds: [embed] });
};

export const classAddCommand: Command = {
  data: classAddDefinition,
  execute: handleClassAdd,
};
