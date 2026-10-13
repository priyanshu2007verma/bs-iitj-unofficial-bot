import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { AcademicService } from '../academic/services/academic.service.js';
import { resourceIdSchema } from '../academic/types.js';
import { checkStaffAuthorization } from '../shared/permissions.js';

export const resourceReviewDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('resource-review')
  .setDescription('Staff moderation of pending resource submissions')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('queue')
      .setDescription('View pending resource submissions awaiting moderation')
      .addIntegerOption((opt) =>
        opt
          .setName('page')
          .setDescription('Page number')
          .setMinValue(1)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('approve')
      .setDescription('Approve and publish a pending resource submission')
      .addStringOption((opt) =>
        opt
          .setName('resource_id')
          .setDescription('The UUID of the pending resource to approve')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reject')
      .setDescription('Reject a pending resource submission with a required reason')
      .addStringOption((opt) =>
        opt
          .setName('resource_id')
          .setDescription('The UUID of the pending resource to reject')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Explanation of rejection for audit and contributor feedback')
          .setMinLength(5)
          .setMaxLength(500)
          .setRequired(true),
      ),
  );

export const handleResourceReview: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 1. Enforce verified staff authorization before any deferral or database operations
  checkStaffAuthorization(interaction);

  // 2. Acknowledge promptly as ephemeral response
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const subcommand = interaction.options.getSubcommand();
  const academicService = new AcademicService();

  if (subcommand === 'queue') {
    const page = interaction.options.getInteger('page') ?? 1;
    const limit = 5;
    const offset = (page - 1) * limit;

    const [totalPending, pendingItems] = await Promise.all([
      academicService.countPendingSubmissions(interaction.guildId, true),
      academicService.listPendingSubmissions(interaction.guildId, true, limit, offset),
    ]);

    const totalPages = Math.ceil(totalPending / limit) || 1;
    const view = academicService.renderPendingQueuePage(
      pendingItems,
      page,
      totalPages,
      totalPending,
      interaction.user.id,
    );

    await interaction.editReply({
      embeds: [view.embed],
      components: view.components,
    });
    return;
  }

  if (subcommand === 'approve') {
    const rawResourceId = interaction.options.getString('resource_id', true).trim();
    const parseResult = resourceIdSchema.safeParse(rawResourceId);

    if (!parseResult.success) {
      await interaction.editReply({
        content:
          '❌ Invalid resource ID format. Please provide a valid resource UUID (e.g. `123e4567-e89b-12d3-a456-426614174000`).',
      });
      return;
    }

    const resourceId = parseResult.data;

    try {
      const approved = await academicService.approveSubmission(
        interaction.guildId,
        resourceId,
        interaction.user.id,
        true,
      );

      const embed = new EmbedBuilder()
        .setTitle('✅ Resource Approved and Published')
        .setColor(0x57f287)
        .setDescription(
          `Resource **"${approved.title}"** has been approved and published to the student catalog.`,
        )
        .addFields(
          { name: 'Subject', value: approved.subjectCode, inline: true },
          { name: 'Category', value: approved.category, inline: true },
          { name: 'Contributor', value: `<@${approved.contributorId}>`, inline: true },
          { name: 'Resource ID', value: `\`${approved.id}\``, inline: false },
        )
        .setFooter({ text: `Approved by ${interaction.user.tag}` })
        .setTimestamp();

      await interaction.editReply({
        embeds: [embed],
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await interaction.editReply({
        content: `❌ ${errorMsg}`,
      });
    }
    return;
  }

  if (subcommand === 'reject') {
    const rawResourceId = interaction.options.getString('resource_id', true).trim();
    const rawReason = interaction.options.getString('reason', true).trim();

    const parseResult = resourceIdSchema.safeParse(rawResourceId);
    if (!parseResult.success) {
      await interaction.editReply({
        content:
          '❌ Invalid resource ID format. Please provide a valid resource UUID (e.g. `123e4567-e89b-12d3-a456-426614174000`).',
      });
      return;
    }

    if (!rawReason || rawReason.length < 5) {
      await interaction.editReply({
        content: '❌ Rejection reason must be at least 5 characters long.',
      });
      return;
    }

    const resourceId = parseResult.data;

    try {
      const rejected = await academicService.rejectSubmission(
        interaction.guildId,
        resourceId,
        interaction.user.id,
        rawReason,
        true,
      );

      const embed = new EmbedBuilder()
        .setTitle('🚫 Resource Submission Rejected')
        .setColor(0xed4245)
        .setDescription(
          `Resource submission **"${rejected.title}"** was rejected and will not be published.`,
        )
        .addFields(
          { name: 'Subject', value: rejected.subjectCode, inline: true },
          { name: 'Contributor', value: `<@${rejected.contributorId}>`, inline: true },
          { name: 'Reason', value: rawReason, inline: false },
          { name: 'Resource ID', value: `\`${rejected.id}\``, inline: false },
        )
        .setFooter({ text: `Rejected by ${interaction.user.tag}` })
        .setTimestamp();

      await interaction.editReply({
        embeds: [embed],
      });
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await interaction.editReply({
        content: `❌ ${errorMsg}`,
      });
    }
    return;
  }
};

export const resourceReviewCommand: Command = {
  data: resourceReviewDefinition,
  execute: handleResourceReview,
};
