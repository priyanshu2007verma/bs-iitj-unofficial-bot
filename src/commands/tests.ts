import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ScheduleRepository } from '../scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { ScheduleService } from '../scheduling/services/schedule.service.js';
import { formatIstDateTime } from '../scheduling/timezone.js';

export const testsDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('tests')
  .setDescription('View upcoming quizzes, exams, and assignment deadlines')
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Filter by subject code')
      .addChoices(
        { name: 'BDA', value: 'BDA' },
        { name: 'LANA', value: 'LANA' },
        { name: 'ATA', value: 'ATA' },
        { name: 'FSP', value: 'FSP' },
      )
      .setRequired(false),
  );

export const handleTests: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  const subjectCode = interaction.options.getString('subject') ?? undefined;
  const pool = getPool();
  const scheduleRepo = new ScheduleRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);

  const now = new Date();
  const forwardWindow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000); // 30 days ahead

  const items = await scheduleService.getUpcomingOccurrences({
    guild_id: interaction.guildId,
    from: now,
    to: forwardWindow,
    subjectCode,
    limit: 10,
  });

  // Filter assessment types
  const testItems = items.filter((item) =>
    ['quiz', 'exam', 'assignment_deadline', 'project_presentation'].includes(item.event.event_type),
  );

  const embed = new EmbedBuilder()
    .setTitle(
      `📝 Upcoming Tests & Deadlines ${subjectCode ? `(${subjectCode.toUpperCase()})` : ''}`,
    )
    .setColor(0xff4d4f)
    .setFooter({ text: 'BS IITJ Academic Hub • Showing assessments for next 30 days (IST)' })
    .setTimestamp();

  if (testItems.length === 0) {
    embed.setDescription('No tests, exams, or assignment deadlines found for the next 30 days.');
  } else {
    for (const item of testItems) {
      const timeStr = formatIstDateTime(item.occurrence.start_time);
      const subBadge = item.subjectCode ? `[${item.subjectCode}] ` : '';
      let desc = `🕒 **${timeStr}**\nType: \`${item.event.event_type.replace('_', ' ').toUpperCase()}\``;
      if (item.occurrence.location) desc += ` • 📍 ${item.occurrence.location}`;
      if (item.event.description) desc += `\n*${item.event.description}*`;
      embed.addFields({
        name: `${subBadge}${item.event.title}`,
        value: desc,
        inline: false,
      });
    }
  }

  await interaction.editReply({ embeds: [embed] });
};

export const testsCommand: Command = {
  data: testsDefinition,
  execute: handleTests,
};
