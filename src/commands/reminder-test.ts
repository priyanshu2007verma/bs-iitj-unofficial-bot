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
import { GuildConfigRepository } from '../database/repositories/guild-config.repository.js';
import { checkStaffAuthorization } from '../shared/permissions.js';

export const reminderTestDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('reminder-test')
  .setDescription('Send a test notification to verify channel and personal DM delivery (Dev only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addUserOption((opt) =>
    opt
      .setName('target_user')
      .setDescription(
        'Target member to test DM delivery for (must be a consenting member in this server)',
      )
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('event_type')
      .setDescription('Type of event reminder to test (determines target announcement channel)')
      .setRequired(false)
      .addChoices(
        { name: 'Class / Lecture (classes channel)', value: 'lecture' },
        { name: 'Quiz / Exam (tests channel)', value: 'exam' },
      ),
  );

export const handleReminderTest: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: '❌ This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 1. Enforce development-only safety gate
  const isDev = process.env.NODE_ENV === 'development';
  const isEnabled =
    String(process.env.ENABLE_REMINDER_TEST_COMMAND).trim().toLowerCase() === 'true';

  if (!isDev || !isEnabled) {
    await interaction.reply({
      content:
        '⚠️ The `/reminder-test` command is a development-only diagnostic tool and is currently disabled.\n' +
        'To enable it, run the bot in development mode with `NODE_ENV=development` and `ENABLE_REMINDER_TEST_COMMAND=true`.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // 2. Restrict usage to authorized staff
  checkStaffAuthorization(interaction);

  // 3. Promptly acknowledge before performing asynchronous operations
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // 4. Target exactly one explicitly selected consenting member
  const targetUser =
    interaction.options.getUser('target_user') ?? interaction.options.getUser('user');

  if (!targetUser) {
    await interaction.editReply({
      content: '❌ Please select a valid server member to test reminder delivery.',
    });
    return;
  }

  if (targetUser.bot) {
    await interaction.editReply({
      content:
        '❌ Cannot target a bot user for reminder DM testing. Please select a human server member.',
    });
    return;
  }

  let targetMember;
  try {
    targetMember = await interaction.guild.members.fetch(targetUser.id);
  } catch {
    await interaction.editReply({
      content: `❌ The selected user <@${targetUser.id}> is not a member of this server.`,
    });
    return;
  }

  const eventType = interaction.options.getString('event_type') ?? 'lecture';
  const isExam = eventType === 'exam';

  const pool = getPool();
  const guildConfigRepo = new GuildConfigRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const config = await guildConfigRepo.getGuildConfig(interaction.guildId);

  // 5. Verify configured announcement channel and send a clearly labelled TEST announcement
  let channelOutcome: {
    status: 'delivered' | 'skipped' | 'failed';
    channelId?: string;
    messageId?: string;
    error?: string;
  };

  const targetChannelId = isExam
    ? config?.testsChannelId || config?.announcementsChannelId
    : config?.classesChannelId || config?.announcementsChannelId;

  if (!targetChannelId) {
    channelOutcome = {
      status: 'skipped',
      error: `No ${isExam ? 'tests' : 'classes'} or announcements channel configured in guild settings.`,
    };
  } else {
    try {
      const channel = await interaction.client.channels.fetch(targetChannelId);
      if (
        !channel ||
        typeof channel.isTextBased !== 'function' ||
        !channel.isTextBased() ||
        typeof (channel as { isSendable?: () => boolean }).isSendable !== 'function' ||
        !(channel as { isSendable: () => boolean }).isSendable() ||
        typeof (channel as { send?: unknown }).send !== 'function'
      ) {
        channelOutcome = {
          status: 'failed',
          channelId: targetChannelId,
          error: 'Target channel was not found or is not a sendable text-based channel.',
        };
      } else {
        const channelEmbed = new EmbedBuilder()
          .setTitle(
            `🧪 [TEST NOTIFICATION] ${isExam ? 'Upcoming Quiz / Exam' : 'Upcoming Lecture'}`,
          )
          .setColor(isExam ? 0xff4d4f : 0x1890ff)
          .setDescription(
            '⚠️ **THIS IS A TEST ANNOUNCEMENT**\n' +
              'Triggered by authorized staff via `/reminder-test` to verify channel notification dispatching.\n' +
              '_No actual class or exam is taking place._',
          )
          .addFields(
            { name: '📅 Date & Time', value: 'Today at 10:00 AM IST (Test)', inline: false },
            { name: '🏷️ Event Type', value: isExam ? 'EXAM' : 'LECTURE', inline: true },
            {
              name: '📚 Subject',
              value: isExam
                ? 'Basics of Data Analytics (BDA)'
                : 'Linear Algebra and Numerical Analysis (LANA)',
              inline: true,
            },
            { name: '🛠️ Triggered By', value: `<@${interaction.user.id}>`, inline: true },
          )
          .setFooter({ text: 'BS IITJ Unofficial • Reminder Pipeline Test' })
          .setTimestamp();

        const sentMsg = await (
          channel as { send: (opts: { embeds: EmbedBuilder[] }) => Promise<{ id: string }> }
        ).send({ embeds: [channelEmbed] });
        channelOutcome = {
          status: 'delivered',
          channelId: channel.id,
          messageId: sentMsg.id,
        };
      }
    } catch (chErr) {
      channelOutcome = {
        status: 'failed',
        channelId: targetChannelId,
        error: chErr instanceof Error ? chErr.message : String(chErr),
      };
    }
  }

  // 6. Respect member DM notification preference and deliver DM
  let dmOutcome: {
    status: 'delivered' | 'opted_out' | 'failed';
    userId: string;
    error?: string;
  };

  const dmsEnabled = await reminderRepo.getMemberPreference(interaction.guildId, targetMember.id);

  if (!dmsEnabled) {
    dmOutcome = {
      status: 'opted_out',
      userId: targetMember.id,
      error: 'Target member has disabled DM notifications in /reminders settings.',
    };
  } else {
    try {
      const dmEmbed = new EmbedBuilder()
        .setTitle(`🧪 [TEST REMINDER] ${isExam ? 'Upcoming Quiz / Exam' : 'Upcoming Lecture'}`)
        .setColor(isExam ? 0xff4d4f : 0x1890ff)
        .setDescription(
          '⚠️ **THIS IS A TEST NOTIFICATION**\n' +
            'Triggered by authorized staff via `/reminder-test` to verify personal direct message delivery.\n' +
            '_You are receiving this DM as the designated test recipient._',
        )
        .addFields(
          { name: '📅 Date & Time', value: 'Today at 10:00 AM IST (Test)', inline: false },
          { name: '🏷️ Event Type', value: isExam ? 'EXAM' : 'LECTURE', inline: true },
          {
            name: '📚 Subject',
            value: isExam
              ? 'Basics of Data Analytics (BDA)'
              : 'Linear Algebra and Numerical Analysis (LANA)',
            inline: true,
          },
          {
            name: '⚙️ Settings',
            value: 'You can toggle your DM alerts anytime using `/reminders`.',
            inline: false,
          },
        )
        .setFooter({ text: 'BS IITJ Unofficial • Reminder Pipeline Test' })
        .setTimestamp();

      await targetMember.send({ embeds: [dmEmbed] });
      dmOutcome = {
        status: 'delivered',
        userId: targetMember.id,
      };
    } catch (dmErr) {
      dmOutcome = {
        status: 'failed',
        userId: targetMember.id,
        error: dmErr instanceof Error ? dmErr.message : String(dmErr),
      };
    }
  }

  // 7. Record and report channel and DM outcomes independently
  const channelStatusText =
    channelOutcome.status === 'delivered'
      ? `🟢 **Delivered** in <#${channelOutcome.channelId}> (Message: \`${channelOutcome.messageId}\`)`
      : channelOutcome.status === 'skipped'
        ? `⚪ **Skipped** (${channelOutcome.error})`
        : `🔴 **Failed** (${channelOutcome.error})`;

  const dmStatusText =
    dmOutcome.status === 'delivered'
      ? `🟢 **Delivered** to <@${targetMember.id}>`
      : dmOutcome.status === 'opted_out'
        ? `🟡 **Opted Out** (Member has disabled DM notifications)`
        : `🔴 **Failed** (${dmOutcome.error})`;

  let overallTitle = '🟢 Reminder Test Completed Successfully';
  let overallColor = 0x2ecc71; // Green

  const isChannelOk = channelOutcome.status === 'delivered';
  const isDmOk = dmOutcome.status === 'delivered' || dmOutcome.status === 'opted_out';

  if (!isChannelOk && !isDmOk) {
    overallTitle = '🔴 Reminder Test Failed';
    overallColor = 0xe74c3c; // Red
  } else if (!isChannelOk || dmOutcome.status === 'failed') {
    overallTitle = '🟡 Reminder Test Partial Success';
    overallColor = 0xf39c12; // Amber / Orange
  }

  const reportEmbed = new EmbedBuilder()
    .setTitle(overallTitle)
    .setColor(overallColor)
    .setDescription(
      'Detailed results of the test notification dispatch across channel and DM delivery pipelines:',
    )
    .addFields(
      {
        name: '👤 Target Member',
        value: `<@${targetMember.id}> (\`${targetMember.id}\`)`,
        inline: false,
      },
      { name: '📢 Channel Announcement', value: channelStatusText, inline: false },
      { name: '📬 Member Direct Message', value: dmStatusText, inline: false },
    )
    .setFooter({ text: 'BS IITJ Unofficial • Development Diagnostic' })
    .setTimestamp();

  await interaction.editReply({ embeds: [reportEmbed] });
};

export const reminderTestCommand: Command = {
  data: reminderTestDefinition,
  execute: handleReminderTest,
};
