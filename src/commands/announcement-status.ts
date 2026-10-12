import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { AnnouncementRepository } from '../announcements/repositories/announcement.repository.js';
import { checkStaffAuthorization } from '../shared/permissions.js';

export const announcementStatusDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('announcement-status')
  .setDescription('Inspect announcement progress, channel publication, and delivery counters')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt.setName('announcement_id').setDescription('UUID of the announcement').setRequired(true),
  );

export const handleAnnouncementStatus: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Enforce staff permissions before doing any database queries
  checkStaffAuthorization(interaction);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const announcementId = interaction.options.getString('announcement_id', true).trim();

  const pool = getPool();
  const repo = new AnnouncementRepository(pool);

  // Guild-scoped lookup enforces multi-tenant boundary
  const announcement = await repo.getById(interaction.guildId, announcementId);
  if (!announcement) {
    await interaction.editReply({
      content: `❌ Announcement with ID \`${announcementId}\` was not found in this server.`,
    });
    return;
  }

  const stats = await repo.getDeliveryStats(interaction.guildId, announcementId);

  // Format channel publication status
  let channelStatusText = '⏳ Pending';
  if (announcement.channelStatus === 'delivered') {
    channelStatusText = announcement.channelMessageId
      ? `✅ Delivered ([Message](https://discord.com/channels/${announcement.guildId}/${announcement.targetChannelId}/${announcement.channelMessageId}))`
      : '✅ Delivered';
  } else if (announcement.channelStatus === 'failed') {
    channelStatusText = `❌ Failed (${announcement.channelError ?? 'Unknown error'})`;
  } else if (announcement.channelStatus === 'skipped') {
    channelStatusText = '⏭️ Skipped';
  }

  // Determine overall status color and badge
  let statusColor = 0x5865f2; // blurple
  let statusBadge = `ℹ️ ${announcement.status.toUpperCase()}`;

  switch (announcement.status) {
    case 'draft':
      statusColor = 0xfee75c; // yellow
      statusBadge = '📝 DRAFT';
      break;
    case 'queued':
      statusColor = 0x3498db; // blue
      statusBadge = '📥 QUEUED';
      break;
    case 'processing':
      statusColor = 0xe67e22; // orange
      statusBadge = '⚙️ PROCESSING';
      break;
    case 'completed':
      statusColor = 0x2ecc71; // green
      statusBadge = '✅ COMPLETED';
      break;
    case 'failed':
      statusColor = 0xed4245; // red
      statusBadge = '❌ FAILED';
      break;
    case 'cancelled':
      statusColor = 0x95a5a6; // grey
      statusBadge = '🚫 CANCELLED';
      break;
  }

  const embed = new EmbedBuilder()
    .setTitle(`📢 Announcement Status: ${announcement.title}`)
    .setColor(statusColor)
    .addFields(
      { name: 'Status', value: statusBadge, inline: true },
      { name: 'Target Channel', value: `<#${announcement.targetChannelId}>`, inline: true },
      { name: 'Channel Publication', value: channelStatusText, inline: true },
      {
        name: 'DM Broadcast',
        value: announcement.dmBroadcast ? '✅ Enabled' : '❌ Disabled',
        inline: true,
      },
      {
        name: 'Audience Role',
        value: announcement.targetRoleId ? `<@&${announcement.targetRoleId}>` : '*All Members*',
        inline: true,
      },
      {
        name: 'Total Recipients',
        value: stats ? `${stats.total}` : `${announcement.totalRecipients}`,
        inline: true,
      },
    );

  if (announcement.dmBroadcast && stats) {
    const successRate = stats.total > 0 ? Math.round((stats.delivered / stats.total) * 100) : 0;

    embed.addFields({
      name: '📨 DM Delivery Breakdown',
      value: [
        `• **Delivered**: ${stats.delivered}`,
        `• **Failed**: ${stats.failed}`,
        `• **Pending**: ${stats.pending}`,
        `• **Opted Out**: ${stats.optedOut}`,
        `• **Skipped**: ${stats.skipped}`,
        `• **Success Rate**: ${successRate}%`,
      ].join('\n'),
      inline: false,
    });
  }

  embed.addFields(
    {
      name: 'Timestamps',
      value: [
        `• **Created**: <t:${Math.floor(announcement.createdAt.getTime() / 1000)}:R>`,
        `• **Last Updated**: <t:${Math.floor(announcement.updatedAt.getTime() / 1000)}:R>`,
      ].join('\n'),
      inline: false,
    },
    { name: 'Announcement ID', value: `\`${announcement.id}\``, inline: false },
  );

  embed.setFooter({ text: 'BS IITJ Staff Announcement System' }).setTimestamp();

  await interaction.editReply({ embeds: [embed] });
};

export const announcementStatusCommand: Command = {
  data: announcementStatusDefinition,
  execute: handleAnnouncementStatus,
};
