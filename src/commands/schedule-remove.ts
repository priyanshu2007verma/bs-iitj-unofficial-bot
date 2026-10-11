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
import { checkStaffAuthorization } from '../shared/permissions.js';
import { isValidDateString } from '../scheduling/timezone.js';

export const scheduleRemoveDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('schedule-remove')
  .setDescription('Cancel an academic event series or single occurrence (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('event_id')
      .setDescription('The UUID of the event series to cancel')
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('date')
      .setDescription(
        'Specific occurrence date to cancel in YYYY-MM-DD (leave empty to cancel entire series)',
      )
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('reason')
      .setDescription('Reason for cancellation (e.g. Holiday, Instructor unwell)')
      .setMaxLength(255)
      .setRequired(false),
  );

export const handleScheduleRemove: CommandHandler = async (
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

  const eventId = interaction.options.getString('event_id', true);
  const dateStr = interaction.options.getString('date') ?? undefined;
  const reason = interaction.options.getString('reason') ?? undefined;

  if (dateStr && !isValidDateString(dateStr)) {
    await interaction.editReply({
      content: `❌ Invalid date format: \`${dateStr}\`. Must be \`YYYY-MM-DD\`.`,
    });
    return;
  }

  const pool = getPool();
  const scheduleRepo = new ScheduleRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);

  const event = await scheduleRepo.getEventById(interaction.guildId, eventId);
  if (!event) {
    await interaction.editReply({
      content: `❌ Event with ID \`${eventId}\` was not found in this server.`,
    });
    return;
  }

  const { cancelledSeries, cancelledOccurrence } = await scheduleService.cancelSchedule(
    interaction.guildId,
    eventId,
    dateStr,
    reason,
  );

  const embed = new EmbedBuilder();
  if (dateStr) {
    if (!cancelledOccurrence) {
      await interaction.editReply({
        content: `❌ No scheduled occurrence of event \`${event.title}\` found on date \`${dateStr}\`.`,
      });
      return;
    }
    embed
      .setTitle('🚫 Schedule Occurrence Cancelled')
      .setColor(0xff9900)
      .setDescription(`The occurrence on **${dateStr}** for **${event.title}** has been cancelled.`)
      .addFields(
        { name: 'Event', value: event.title, inline: true },
        { name: 'Date', value: dateStr, inline: true },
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
};

export const scheduleRemoveCommand: Command = {
  data: scheduleRemoveDefinition,
  execute: handleScheduleRemove,
};
