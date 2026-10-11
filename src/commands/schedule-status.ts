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
      { name: '⏳ Pending Queue Jobs', value: `${stats.pendingJobs}`, inline: true },
      { name: '✅ Completed Queue Jobs', value: `${stats.completedJobs}`, inline: true },
      { name: '❌ Failed Queue Jobs', value: `${stats.failedJobs}`, inline: true },
      { name: '🚫 Cancelled Queue Jobs', value: `${stats.cancelledJobs}`, inline: true },
      { name: '📢 Channel Delivered', value: `${stats.channelDelivered}`, inline: true },
      { name: '⚠️ Channel Failed', value: `${stats.channelFailed}`, inline: true },
      { name: '📬 Member DMs Delivered', value: `${stats.deliveredDms}`, inline: true },
      { name: '⚠️ Member DMs Failed', value: `${stats.failedDms}`, inline: true },
      { name: '🔕 Member DMs Opted Out', value: `${stats.optedOutDms}`, inline: true },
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
