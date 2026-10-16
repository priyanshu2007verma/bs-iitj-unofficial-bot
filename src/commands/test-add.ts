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
import type { EventType } from '../scheduling/types.js';

export const testAddDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('test-add')
  .setDescription('Schedule a quiz, exam, or assignment deadline (Staff only)')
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
      .setName('type')
      .setDescription('Test / deadline type')
      .addChoices(
        { name: 'Quiz', value: 'quiz' },
        { name: 'Exam / Midterm / Endterm', value: 'exam' },
        { name: 'Assignment Deadline', value: 'assignment_deadline' },
        { name: 'Project Presentation', value: 'project_presentation' },
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('title')
      .setDescription('Title (e.g. "Quiz 1 - Linear Systems & Matrices")')
      .setMinLength(3)
      .setMaxLength(150)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt.setName('date').setDescription('Date in YYYY-MM-DD (e.g. 2026-10-25)').setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('time')
      .setDescription('Time in 24-hr HH:MM format IST (e.g. 18:00)')
      .setRequired(true),
  )
  .addIntegerOption((opt) =>
    opt
      .setName('duration')
      .setDescription('Duration in minutes (e.g. 60 or 120)')
      .setMinValue(15)
      .setMaxValue(480)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('location')
      .setDescription('Room, portal, or LMS link')
      .setMaxLength(100)
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('description')
      .setDescription('Syllabus or submission guidelines')
      .setMaxLength(1000)
      .setRequired(false),
  )
  .addRoleOption((opt) =>
    opt
      .setName('role')
      .setDescription('Optional role to mention in reminder announcements')
      .setRequired(false),
  );

export const handleTestAdd: CommandHandler = async (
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
  const eventType = interaction.options.getString('type', true) as EventType;
  const title = interaction.options.getString('title', true);
  const dateStr = interaction.options.getString('date', true);
  const timeStr = interaction.options.getString('time', true);
  const durationMinutes = interaction.options.getInteger('duration', true);
  const location = interaction.options.getString('location') ?? null;
  const description = interaction.options.getString('description') ?? null;
  const targetRole = interaction.options.getRole('role') ?? null;

  if (!isValidDateString(dateStr)) {
    await interaction.editReply({
      content: `❌ Invalid date format: \`${dateStr}\`. Please use \`YYYY-MM-DD\` (e.g. 2026-10-25).`,
    });
    return;
  }
  if (!isValidTimeString(timeStr)) {
    await interaction.editReply({
      content: `❌ Invalid time format: \`${timeStr}\`. Please use 24-hour \`HH:MM\` (e.g. 18:00).`,
    });
    return;
  }

  const startTime = parseIstDateTime(dateStr, timeStr);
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

  const { event } = await scheduleService.createEvent({
    guild_id: interaction.guildId,
    subject_id: subject.id,
    title,
    description,
    event_type: eventType,
    is_recurring: false,
    start_time: startTime,
    end_time: endTime,
    lead_time_minutes:
      eventType === 'quiz' || eventType === 'assignment_deadline'
        ? [720, 120] // 12h and 2h prior for deadlines and quizzes
        : [1440, 60], // 24h and 1h prior for exams and presentations
    target_role_id: targetRole?.id ?? null,
    created_by: interaction.user.id,
  });

  const embed = new EmbedBuilder()
    .setTitle('📝 Assessment / Deadline Scheduled')
    .setColor(0xff4d4f)
    .addFields(
      { name: 'Title', value: event.title, inline: false },
      { name: 'Subject', value: `${subject.name} (${subject.code})`, inline: true },
      { name: 'Type', value: event.event_type.replace('_', ' ').toUpperCase(), inline: true },
      { name: 'Date & Time (IST)', value: formatIstDateTime(event.start_time), inline: false },
      { name: 'Duration', value: `${durationMinutes} minutes`, inline: true },
      {
        name: 'Target Role',
        value: targetRole ? `<@&${targetRole.id}>` : 'None (No role ping)',
        inline: true,
      },
      { name: 'Event ID', value: `\`${event.id}\``, inline: false },
    )
    .setFooter({ text: `Scheduled by ${interaction.user.tag} • Alerts will fire 24h & 1h prior` })
    .setTimestamp();

  if (location) embed.addFields({ name: 'Location / Platform', value: location, inline: true });
  if (description) embed.addFields({ name: 'Guidelines', value: description, inline: false });

  await interaction.editReply({ embeds: [embed] });
};

export const testAddCommand: Command = {
  data: testAddDefinition,
  execute: handleTestAdd,
};
