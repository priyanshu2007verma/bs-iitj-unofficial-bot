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

export const scheduleDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('schedule')
  .setDescription('View unified academic agenda for upcoming days')
  .addIntegerOption((opt) =>
    opt
      .setName('days')
      .setDescription('Number of days to display (default: 7, max: 30)')
      .setMinValue(1)
      .setMaxValue(30)
      .setRequired(false),
  )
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

export const handleSchedule: CommandHandler = async (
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

  const days = interaction.options.getInteger('days') ?? 7;
  const subjectCode = interaction.options.getString('subject') ?? undefined;

  const pool = getPool();
  const scheduleRepo = new ScheduleRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);

  const now = new Date();
  const forwardWindow = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  const items = await scheduleService.getUpcomingOccurrences({
    guild_id: interaction.guildId,
    from: now,
    to: forwardWindow,
    subjectCode,
    limit: 15,
  });

  const embed = new EmbedBuilder()
    .setTitle(`📅 Academic Schedule (Next ${days} Days)`)
    .setColor(0x7289da)
    .setFooter({ text: 'BS IITJ Academic Hub • All times in Asia/Kolkata (IST)' })
    .setTimestamp();

  if (items.length === 0) {
    embed.setDescription(`No scheduled academic events found in the next ${days} days.`);
  } else {
    for (const item of items) {
      const timeStr = formatIstDateTime(item.occurrence.start_time);
      const subBadge = item.subjectCode ? `[${item.subjectCode}] ` : '';
      let desc = `🕒 **${timeStr}**\nType: \`${item.event.event_type.replace('_', ' ').toUpperCase()}\``;
      if (item.occurrence.location) desc += ` • 📍 ${item.occurrence.location}`;
      if (item.occurrence.meet_url) desc += ` • [🔗 Link](${item.occurrence.meet_url})`;

      const eventIdStr = item.event?.id ? `\`${item.event.id}\`` : '*(Not available)*';
      const occurrenceIdStr = item.occurrence?.id ? `\`${item.occurrence.id}\`` : '*(Not available)*';
      desc += `\n**Event ID:** ${eventIdStr}\n**Occurrence ID:** ${occurrenceIdStr}`;

      if (desc.length > 1024) {
        desc = desc.slice(0, 1021) + '...';
      }

      embed.addFields({
        name: `${subBadge}${item.event.title}`,
        value: desc,
        inline: false,
      });
    }
  }

  await interaction.editReply({ embeds: [embed] });
};

export const scheduleCommand: Command = {
  data: scheduleDefinition,
  execute: handleSchedule,
};
