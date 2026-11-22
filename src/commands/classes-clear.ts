import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ScheduleRepository } from '../scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { ScheduleService, BulkClearPreview } from '../scheduling/services/schedule.service.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { formatIstDateTime } from '../scheduling/timezone.js';

export const classesClearDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('classes-clear')
  .setDescription('Bulk clear upcoming class entries within a date range (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('start_date')
      .setDescription('Start date in YYYY-MM-DD IST (defaults to tomorrow)')
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('end_date')
      .setDescription('End date in YYYY-MM-DD IST (leave empty to clear all upcoming classes)')
      .setRequired(false),
  )
  .addStringOption((opt) =>
    opt
      .setName('subject')
      .setDescription('Filter by subject code (leave empty for all subjects)')
      .addChoices(
        { name: 'BDA', value: 'BDA' },
        { name: 'LANA', value: 'LANA' },
        { name: 'ATA', value: 'ATA' },
        { name: 'FSP', value: 'FSP' },
      )
      .setRequired(false),
  );

export const handleClassesClear: CommandHandler = async (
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

  const startDate = interaction.options.getString('start_date') ?? undefined;
  const endDate = interaction.options.getString('end_date') ?? undefined;
  const subjectCode = interaction.options.getString('subject') ?? undefined;

  const pool = getPool();
  const scheduleRepo = new ScheduleRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const scheduleService = new ScheduleService(pool, scheduleRepo, reminderRepo);

  let preview: BulkClearPreview;
  try {
    preview = await scheduleService.previewBulkClearClasses(interaction.guildId, {
      startDate,
      endDate,
      subjectCode,
    });
  } catch (err) {
    await interaction.editReply({
      content: `❌ ${(err as Error).message}`,
    });
    return;
  }

  if (preview.count === 0) {
    const emptyEmbed = new EmbedBuilder()
      .setTitle('ℹ️ No Classes Found to Clear')
      .setColor(0x3498db)
      .setDescription(
        'No scheduled classes matched the specified range and filters in this server.',
      )
      .addFields(
        {
          name: 'Date Range',
          value: `${preview.startDateStr} to ${preview.endDateStr ?? 'All upcoming'} (IST)`,
          inline: true,
        },
        {
          name: 'Subject Filter',
          value: subjectCode ? `\`${subjectCode.toUpperCase()}\`` : 'All subjects',
          inline: true,
        },
      )
      .setFooter({ text: 'Exams, quizzes, deadlines, and past classes are never deleted.' })
      .setTimestamp();

    await interaction.editReply({ embeds: [emptyEmbed] });
    return;
  }

  const sampleList = preview.occurrences
    .slice(0, 8)
    .map((o) => {
      const timeStr = formatIstDateTime(o.startTime);
      const subBadge = o.subjectCode ? `[${o.subjectCode}] ` : '';
      return `• ${subBadge}**${o.title}** (${o.eventType.toUpperCase()})\n  🕒 \`${timeStr}\``;
    })
    .join('\n');

  const extraCount = preview.count > 8 ? preview.count - 8 : 0;
  const classListText =
    extraCount > 0 ? `${sampleList}\n*...and ${extraCount} more class entries.*` : sampleList;

  const previewEmbed = new EmbedBuilder()
    .setTitle('⚠️ Confirm Bulk Class Deletion')
    .setColor(0xff9900)
    .setDescription(
      `You are about to bulk-delete upcoming class entries. Please review the preview below.\n\n` +
        `**This operation cannot be undone.** Tests, exams, and completed past classes will not be touched.`,
    )
    .addFields(
      {
        name: 'Classes to Delete',
        value: `**${preview.count}** class entries`,
        inline: true,
      },
      {
        name: 'Reminders to Cancel',
        value: `**${preview.pendingRemindersCount}** pending alerts`,
        inline: true,
      },
      {
        name: 'Date Range',
        value: `${preview.startDateStr} to ${preview.endDateStr ?? 'All upcoming'} (IST)${preview.isDefaultRange ? ' *(default starts tomorrow)*' : ''}`,
        inline: false,
      },
      {
        name: 'Subject',
        value: subjectCode ? `\`${subjectCode.toUpperCase()}\`` : 'All subjects',
        inline: true,
      },
      {
        name: 'Affected Classes Preview',
        value: classListText.slice(0, 1024),
        inline: false,
      },
    )
    .setFooter({ text: `Requested by ${interaction.user.tag} • Expires in 60s` })
    .setTimestamp();

  const confirmBtn = new ButtonBuilder()
    .setCustomId(`classes_clear_confirm:${interaction.id}`)
    .setLabel(`Confirm Delete (${preview.count})`)
    .setStyle(ButtonStyle.Danger)
    .setEmoji('🗑️');

  const cancelBtn = new ButtonBuilder()
    .setCustomId(`classes_clear_cancel:${interaction.id}`)
    .setLabel('Cancel')
    .setStyle(ButtonStyle.Secondary)
    .setEmoji('✖️');

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(confirmBtn, cancelBtn);

  const responseMsg = await interaction.editReply({
    embeds: [previewEmbed],
    components: [actionRow],
  });

  const collector = responseMsg.createMessageComponentCollector({
    componentType: ComponentType.Button,
    time: 60_000,
  });

  collector.on('collect', async (btnInteraction) => {
    if (btnInteraction.user.id !== interaction.user.id) {
      await btnInteraction.reply({
        content: `⛔ Only <@${interaction.user.id}> can confirm or cancel this operation.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Disable buttons immediately to prevent duplicate execution
    confirmBtn.setDisabled(true);
    cancelBtn.setDisabled(true);
    await btnInteraction.update({
      components: [actionRow],
    });

    if (btnInteraction.customId.startsWith('classes_clear_cancel:')) {
      const cancelEmbed = new EmbedBuilder()
        .setTitle('🚫 Bulk Class Deletion Cancelled')
        .setColor(0x95a5a6)
        .setDescription(
          `Operation cancelled by <@${btnInteraction.user.id}>. No schedule or reminder records were modified.`,
        )
        .setTimestamp();

      await interaction.editReply({
        embeds: [cancelEmbed],
        components: [],
      });
      collector.stop('cancelled');
      return;
    }

    if (btnInteraction.customId.startsWith('classes_clear_confirm:')) {
      try {
        const result = await scheduleService.executeBulkClearClasses(
          interaction.guildId!,
          {
            startDate,
            endDate,
            subjectCode,
          },
          btnInteraction.user.id,
        );

        const successEmbed = new EmbedBuilder()
          .setTitle('✅ Bulk Class Schedule Cleared')
          .setColor(0x2ecc71)
          .setDescription(
            `Successfully cleared **${result.deletedOccurrencesCount}** class schedule entries from the timetable.`,
          )
          .addFields(
            {
              name: 'Deleted Classes',
              value: `**${result.deletedOccurrencesCount}** occurrences removed`,
              inline: true,
            },
            {
              name: 'Cancelled Reminders',
              value: `**${result.cancelledRemindersCount}** pending jobs cancelled`,
              inline: true,
            },
            {
              name: 'Date Range',
              value: `${result.startDateStr} to ${result.endDateStr ?? 'All upcoming'} (IST)`,
              inline: false,
            },
            {
              name: 'Authorized Staff',
              value: `<@${btnInteraction.user.id}>`,
              inline: true,
            },
          )
          .setFooter({ text: 'All exams, tests, and past completed classes remain preserved.' })
          .setTimestamp();

        await interaction.editReply({
          embeds: [successEmbed],
          components: [],
        });
        collector.stop('confirmed');
      } catch (err) {
        const errorEmbed = new EmbedBuilder()
          .setTitle('❌ Bulk Class Deletion Failed')
          .setColor(0xed4245)
          .setDescription(`An error occurred while clearing classes: ${(err as Error).message}`)
          .setTimestamp();

        await interaction.editReply({
          embeds: [errorEmbed],
          components: [],
        });
        collector.stop('error');
      }
    }
  });

  collector.on('end', async (_collected, reason) => {
    if (reason === 'time') {
      confirmBtn.setDisabled(true);
      cancelBtn.setDisabled(true);
      const expiredEmbed = new EmbedBuilder()
        .setTitle('⏳ Confirmation Expired')
        .setColor(0x7f8c8d)
        .setDescription('The 60-second confirmation window has expired. No classes were deleted.')
        .setTimestamp();

      await interaction
        .editReply({
          embeds: [expiredEmbed],
          components: [],
        })
        .catch(() => {});
    }
  });
};

export const classesClearCommand: Command = {
  data: classesClearDefinition,
  execute: handleClassesClear,
};
