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

export const announcementRetryDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('announcement-retry')
  .setDescription('Retry eligible failed deliveries and channel publication for an announcement')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('announcement_id')
      .setDescription('UUID of the announcement to retry')
      .setRequired(true),
  )
  .addBooleanOption((opt) =>
    opt
      .setName('retry_channel')
      .setDescription(
        'Retry publishing to the Discord channel if channel status failed (default: true)',
      )
      .setRequired(false),
  );

export const handleAnnouncementRetry: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Enforce staff permissions before doing any database mutations
  checkStaffAuthorization(interaction);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const announcementId = interaction.options.getString('announcement_id', true).trim();
  const retryChannel = interaction.options.getBoolean('retry_channel') ?? true;

  const pool = getPool();
  const repo = new AnnouncementRepository(pool);

  // 1. Guild-scoped lookup
  const announcement = await repo.getById(interaction.guildId, announcementId);
  if (!announcement) {
    await interaction.editReply({
      content: `❌ Announcement with ID \`${announcementId}\` was not found in this server.`,
    });
    return;
  }

  // 2. Reject retry during active background processing
  if (announcement.status === 'processing') {
    await interaction.editReply({
      content: `⚠️ Announcement \`${announcement.title}\` is currently being actively processed by the background dispatcher. Please wait until processing completes before initiating a retry.`,
    });
    return;
  }

  // 3. Inspect eligible failed items
  const failedRecipientIds = await repo.getRetryRecipients(interaction.guildId, announcementId);
  const channelNeedsRetry = retryChannel && announcement.channelStatus === 'failed';

  if (failedRecipientIds.length === 0 && !channelNeedsRetry) {
    await interaction.editReply({
      content: `ℹ️ Announcement \`${announcement.title}\` has no eligible failed recipients or failed channel publications to retry. Delivered and opted-out recipients are never re-sent.`,
    });
    return;
  }

  // 4. Atomically reset failed items and transition status to queued
  try {
    const result = await repo.resetAnnouncementForRetry(
      interaction.guildId,
      announcementId,
      retryChannel,
    );

    const embed = new EmbedBuilder()
      .setTitle('🔄 Announcement Queued for Retry')
      .setColor(0x3498db)
      .setDescription(
        `Announcement **${announcement.title}** has been successfully reset and returned to the background delivery queue.`,
      )
      .addFields(
        {
          name: 'Reset Failed Recipients',
          value: `${result.resetRecipientsCount} recipients reset to pending`,
          inline: true,
        },
        {
          name: 'Channel Publication Reset',
          value: result.channelReset ? '✅ Reset to pending' : '⏭️ Not needed',
          inline: true,
        },
        {
          name: 'New Status',
          value: '📥 `queued`',
          inline: true,
        },
      )
      .setFooter({ text: `Retried by ${interaction.user.tag}` })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    await interaction.editReply({
      content: `❌ Failed to initiate announcement retry: ${errorMsg}`,
    });
  }
};

export const announcementRetryCommand: Command = {
  data: announcementRetryDefinition,
  execute: handleAnnouncementRetry,
};
