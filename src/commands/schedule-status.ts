import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { checkStaffAuthorization } from '../shared/permissions.js';

export const scheduleStatusDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('schedule-status')
  .setDescription('View background reminder queue metrics and delivery health (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export const handleScheduleStatus: CommandHandler = async (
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

  const pool = getPool();
  const reminderRepo = new ReminderRepository(pool);
  const stats = await reminderRepo.getDeliveryStats(interaction.guildId);

  const embed = new EmbedBuilder()
    .setTitle('📊 Academic Scheduling & Queue Health')
    .setColor(0x5865f2)
    .addFields(
      { name: '⏳ Pending Reminder Jobs', value: `${stats.pendingJobs}`, inline: true },
      { name: '✅ Completed Channel Reminders', value: `${stats.completedJobs}`, inline: true },
      { name: '❌ Failed Channel Reminders', value: `${stats.failedJobs}`, inline: true },
      { name: '📬 Delivered Member DMs', value: `${stats.deliveredDms}`, inline: true },
      { name: '⚠️ Failed Member DMs', value: `${stats.failedDms}`, inline: true },
    )
    .setDescription(
      'Worker health: Running background poll every 30s with atomic SKIP LOCKED transactions.',
    )
    .setFooter({ text: 'BS IITJ Unofficial Bot • Background Queue Status' })
    .setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const scheduleStatusCommand: Command = {
  data: scheduleStatusDefinition,
  execute: handleScheduleStatus,
};
