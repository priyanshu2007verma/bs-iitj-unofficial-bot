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

export const classesDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('classes')
  .setDescription('View upcoming lectures, tutorials, and practical classes')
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

export const handleClasses: CommandHandler = async (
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
  const forwardWindow = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000); // 14 days ahead

  const items = await scheduleService.getUpcomingOccurrences({
    guild_id: interaction.guildId,
    from: now,
    to: forwardWindow,
    subjectCode,
    limit: 10,
  });

  // Filter only class types: lecture, tutorial, practical
  const classItems = items.filter((item) =>
    ['lecture', 'tutorial', 'practical'].includes(item.event.event_type),
  );

  const embed = new EmbedBuilder()
    .setTitle(`🎓 Upcoming Classes ${subjectCode ? `(${subjectCode.toUpperCase()})` : ''}`)
    .setColor(0x1890ff)
    .setFooter({ text: 'BS IITJ Academic Hub • Showing classes for next 14 days (IST)' })
    .setTimestamp();

  if (classItems.length === 0) {
    embed.setDescription('No upcoming classes found scheduled for the next 14 days.');
  } else {
    for (const item of classItems) {
      const timeStr = formatIstDateTime(item.occurrence.start_time);
      const subBadge = item.subjectCode ? `[${item.subjectCode}] ` : '';
      let desc = `🕒 **${timeStr}**\nType: \`${item.event.event_type.toUpperCase()}\``;
      if (item.occurrence.location) desc += ` • 📍 ${item.occurrence.location}`;
      if (item.occurrence.meet_url) desc += ` • [🔗 Join Meeting](${item.occurrence.meet_url})`;
      embed.addFields({
        name: `${subBadge}${item.event.title}`,
        value: desc,
        inline: false,
      });
    }
  }

  await interaction.editReply({ embeds: [embed] });
};

export const classesCommand: Command = {
  data: classesDefinition,
  execute: handleClasses,
};
