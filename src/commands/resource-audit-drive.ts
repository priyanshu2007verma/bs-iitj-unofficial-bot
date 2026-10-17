import {
  AttachmentBuilder,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { loadConfig } from '../config/index.js';
import { resolveGoogleDriveCredentials } from '../academic/services/drive-credential.provider.js';
import { DriveAuditService } from '../academic/services/drive-audit.service.js';

export const resourceAuditDriveDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-audit-drive')
  .setDescription('Staff diagnostic: read-only Google Drive inventory audit (Gate 5)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export const handleResourceAuditDrive: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: '❌ This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 1. Strict staff authorization check before any deferral or Drive API requests
  checkStaffAuthorization(interaction);

  // 2. Ephemeral response acknowledgment
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // 3. Resolve existing Google Drive credentials
  let config;
  try {
    config = loadConfig();
  } catch (err: unknown) {
    await interaction.editReply({
      content: `❌ Configuration error: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  const credResolution = resolveGoogleDriveCredentials(config);
  if (credResolution.status !== 'ready' || !credResolution.rootFolderId) {
    await interaction.editReply({
      content: `❌ Google Drive integration is unavailable: ${
        credResolution.status === 'disabled'
          ? credResolution.reason
          : 'Google Drive root folder ID is not configured.'
      }`,
    });
    return;
  }

  try {
    // 4. Run read-only audit
    const report = await DriveAuditService.runAudit(
      credResolution.client,
      credResolution.rootFolderId,
    );

    // 5. Serialize sanitized diagnostic report as JSON attachment
    const sanitizedJson = JSON.stringify(report, null, 2);
    const attachment = new AttachmentBuilder(Buffer.from(sanitizedJson, 'utf-8'), {
      name: `drive-audit-report-${Date.now()}.json`,
      description: 'Sanitized Google Drive inventory audit diagnostic report',
    });

    const verifiedMatchesCount = report.reconciledFiles.filter(
      (f) => f.status === 'VERIFIED_INVENTORY_MATCH',
    ).length;

    const unresolvedCount = report.reconciledFiles.filter(
      (f) => f.status !== 'VERIFIED_INVENTORY_MATCH',
    ).length;

    // 6. Build summary Discord Embed
    const embed = new EmbedBuilder()
      .setTitle('🔍 Google Drive Resource Inventory Audit')
      .setColor(report.isSafeForReview ? 0x57f287 : 0xed4245)
      .setDescription(
        report.isSafeForReview
          ? '✅ **Audit Passed & Safe For Review**: Inventory matches the 4 approved database items with 100% fidelity. Root folder is active and healthy.'
          : '⚠️ **Audit Incomplete or Unsafe For Review**: Anomalies, extra items, trashed ancestry, or unhandled errors were detected.',
      )
      .addFields(
        {
          name: 'Audit Completeness',
          value: report.isComplete ? 'Complete (`isComplete: true`)' : 'Incomplete (`isComplete: false`)',
          inline: true,
        },
        {
          name: 'Safe For Review',
          value: report.isSafeForReview ? '`true`' : '`false`',
          inline: true,
        },
        {
          name: 'Root Status',
          value: `\`${report.rootValidation.status}\``,
          inline: true,
        },
        {
          name: 'Folders Discovered',
          value: `${report.totalFoldersDiscovered}`,
          inline: true,
        },
        {
          name: 'Files Discovered',
          value: `${report.totalFilesDiscovered}`,
          inline: true,
        },
        {
          name: 'Verified DB Matches',
          value: `**${verifiedMatchesCount} / 4**`,
          inline: true,
        },
        {
          name: 'Unresolved / Extra Items',
          value: `${unresolvedCount}`,
          inline: true,
        },
        {
          name: 'Recorded Failures',
          value: `${report.failures.length}`,
          inline: true,
        },
        {
          name: 'Limits Exceeded',
          value: report.limitsExceeded ? `Yes (${report.limitExceededReason})` : 'No',
          inline: true,
        },
      )
      .setFooter({
        text: `Executed by ${interaction.user.tag} • Read-Only Gate 5 Diagnostic`,
      })
      .setTimestamp();

    await interaction.editReply({
      embeds: [embed],
      files: [attachment],
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    await interaction.editReply({
      content: `❌ Diagnostic audit failed with an unexpected error: ${errorMsg}`,
    });
  }
};

export const resourceAuditDriveCommand: Command = {
  data: resourceAuditDriveDefinition,
  execute: handleResourceAuditDrive,
};
