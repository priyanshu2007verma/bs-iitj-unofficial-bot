import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { ResourceSubmissionRepository } from '../academic/repositories/resource-submission.repository.js';
import { resourceIdSchema } from '../academic/types.js';
import { checkStaffAuthorization } from '../shared/permissions.js';

export const resourceRecoverDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-recover')
  .setDescription('Staff inspection of staged submissions requiring recovery or reconciliation')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addIntegerOption((opt) =>
    opt
      .setName('page')
      .setDescription('Page number of recovery queue')
      .setMinValue(1)
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('submission_id')
      .setDescription('Specific staged submission UUID to inspect')
      .setRequired(false),
  );

export const handleResourceRecover: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 1. Strict staff authorization check before deferring
  checkStaffAuthorization(interaction);

  // 2. Acknowledge promptly as ephemeral response
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const rawSubmissionId = interaction.options.getString('submission_id');
  const page = interaction.options.getInteger('page') ?? 1;

  const academicService = new AcademicService(
    undefined,
    undefined,
    undefined,
    new ResourceSubmissionRepository(),
  );

  // Single submission inspection branch
  if (rawSubmissionId) {
    const trimmedId = rawSubmissionId.trim();
    const parseResult = resourceIdSchema.safeParse(trimmedId);

    if (!parseResult.success) {
      await interaction.editReply({
        content:
          '❌ Invalid submission ID format. Please provide a valid UUID (e.g. `123e4567-e89b-12d3-a456-426614174000`).',
      });
      return;
    }

    const submissionId = parseResult.data;
    const submission = await academicService.getSubmissionById(
      interaction.guildId,
      submissionId,
      true,
    );

    if (!submission) {
      await interaction.editReply({
        content: `❌ Staged submission with ID \`${submissionId}\` was not found in this server.`,
      });
      return;
    }

    let stateBadge = `\`${submission.status}\``;
    if (submission.status === 'pending_verification') {
      stateBadge = '⚠️ **Pending Verification** *(Upload interrupted / timeout)*';
    } else if (submission.driveFileId && !submission.resourceId) {
      stateBadge = '📦 **Drive Upload Confirmed** *(Missing catalog record)*';
    } else if (submission.status === 'upload_failed') {
      stateBadge = '❌ **Upload Failed**';
    }

    const driveInfo = submission.driveFileId
      ? `[🔗 Inspect in Drive](https://drive.google.com/file/d/${encodeURIComponent(submission.driveFileId)}/view)\n\`ID: ${submission.driveFileId}\``
      : '*No Drive file record*';

    const catalogStatus = submission.resourceId
      ? `\`${submission.resourceId}\``
      : '*Not linked to catalog*';

    // Sanitize failure reason
    let sanitizedReason = 'None';
    if (submission.failureReason) {
      sanitizedReason = submission.failureReason
        .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
        .replace(/key=[A-Za-z0-9\-._~+/]+/gi, 'key=[REDACTED]');
      if (sanitizedReason.length > 250) {
        sanitizedReason = `${sanitizedReason.slice(0, 247)}...`;
      }
    }

    const dateStr = submission.createdAt ? submission.createdAt.toISOString() : 'Unknown';

    const embed = new EmbedBuilder()
      .setTitle(`🔧 Staged Submission Inspection — ${submission.filename}`)
      .setColor(0xe67e22)
      .setDescription(`Detailed reconciliation metadata for staged submission \`${submission.id}\`.`)
      .addFields(
        { name: 'Title', value: submission.title, inline: false },
        { name: 'Lifecycle Status', value: stateBadge, inline: false },
        { name: 'Subject ID', value: `\`${submission.subjectId}\``, inline: true },
        { name: 'Category', value: submission.category, inline: true },
        { name: 'Contributor', value: `<@${submission.contributorId}>`, inline: true },
        { name: 'Google Drive File', value: driveInfo, inline: false },
        { name: 'Catalog Resource ID', value: catalogStatus, inline: true },
        { name: 'File Size', value: `${submission.fileSizeBytes} bytes`, inline: true },
        { name: 'MIME Type', value: submission.mimeType, inline: true },
        { name: 'Created At', value: dateStr, inline: false },
        { name: 'Failure Detail', value: sanitizedReason, inline: false },
      )
      .setFooter({ text: `Inspected by ${interaction.user.tag}` })
      .setTimestamp();

    await interaction.editReply({
      embeds: [embed],
    });
    return;
  }

  // Queue inspection branch
  const limit = 50; // Bounded fetch for pagination
  const allRecoveries = await academicService.listSubmissionsForRecovery(
    interaction.guildId,
    true,
    limit,
  );

  const totalCount = allRecoveries.length;
  const pageSize = 5;
  const totalPages = Math.ceil(totalCount / pageSize) || 1;
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const pageItems = allRecoveries.slice(startIndex, startIndex + pageSize);

  const view = academicService.renderRecoveryPage(
    pageItems,
    safePage,
    totalPages,
    totalCount,
    interaction.user.id,
  );

  await interaction.editReply({
    embeds: [view.embed],
    components: view.components,
  });
};

export const resourceRecoverCommand: Command = {
  data: resourceRecoverDefinition,
  execute: handleResourceRecover,
};
