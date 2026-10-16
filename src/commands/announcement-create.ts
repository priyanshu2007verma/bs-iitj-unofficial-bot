import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { ReminderRepository } from '../scheduling/repositories/reminder.repository.js';
import { AnnouncementRepository } from '../announcements/repositories/announcement.repository.js';
import { AnnouncementService } from '../announcements/services/announcement.service.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { logger } from '../shared/logger.js';

export const announcementCreateDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('announcement-create')
  .setDescription('Create and compose a staff announcement with preview and confirmation')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((opt) =>
    opt
      .setName('title')
      .setDescription('Announcement title')
      .setMinLength(3)
      .setMaxLength(150)
      .setRequired(true),
  )
  .addChannelOption((opt) =>
    opt
      .setName('channel')
      .setDescription('Target Discord channel for the public announcement')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('content')
      .setDescription('Announcement body text (Markdown supported)')
      .setMinLength(10)
      .setMaxLength(4000)
      .setRequired(true),
  )
  .addRoleOption((opt) =>
    opt
      .setName('role')
      .setDescription('Optional target role to mention in channel and filter DM broadcast')
      .setRequired(false),
  )
  .addBooleanOption((opt) =>
    opt
      .setName('dm_broadcast')
      .setDescription('Distribute announcement via DM to eligible server members (default: false)')
      .setRequired(false),
  );

export const handleAnnouncementCreate: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guildId || !interaction.guild) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Enforce staff permissions before doing any database or Discord work
  checkStaffAuthorization(interaction);

  // Promptly defer ephemeral response before long-running operations
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const title = interaction.options.getString('title', true).trim();
  const channel = interaction.options.getChannel('channel', true);
  const content = interaction.options.getString('content', true).trim();
  const role = interaction.options.getRole('role');
  const dmBroadcast = interaction.options.getBoolean('dm_broadcast') ?? false;

  // Validate target role if provided
  if (role) {
    if (role.id === interaction.guildId || role.name === '@everyone') {
      await interaction.editReply({
        content:
          '❌ The `@everyone` role cannot be targeted directly. To prevent unintended mass mentions, select a specific role or leave the role option empty for a general announcement without a role ping.',
      });
      return;
    }

    if (!/^\d{17,20}$/.test(role.id)) {
      await interaction.editReply({
        content: '❌ Invalid target role ID provided.',
      });
      return;
    }
  }

  // Validate target channel
  const fetchedChannel = await interaction.client.channels.fetch(channel.id).catch(() => null);
  if (
    !fetchedChannel ||
    !fetchedChannel.isTextBased() ||
    typeof (fetchedChannel as { isSendable?: () => boolean }).isSendable !== 'function' ||
    !(fetchedChannel as { isSendable: () => boolean }).isSendable()
  ) {
    await interaction.editReply({
      content: `❌ The selected channel <#${channel.id}> is not a valid or sendable text channel.`,
    });
    return;
  }

  // Validate bot permissions in the target channel
  const guildMember = await interaction.guild.members.fetchMe().catch(() => null);
  if (guildMember && 'permissionsIn' in fetchedChannel) {
    const perms = (
      fetchedChannel as unknown as {
        permissionsIn: (m: unknown) => { has: (p: bigint[]) => boolean };
      }
    ).permissionsIn(guildMember);
    const requiredPerms = [
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.EmbedLinks,
    ];
    if (!perms.has(requiredPerms)) {
      await interaction.editReply({
        content: `❌ Missing permissions in <#${channel.id}>. The bot requires **View Channel**, **Send Messages**, and **Embed Links** in that channel.`,
      });
      return;
    }

    if (
      role &&
      (role as { mentionable?: boolean }).mentionable === false &&
      !perms.has([PermissionFlagsBits.MentionEveryone])
    ) {
      await interaction.editReply({
        content: `⚠️ The role <@&${role.id}> is not set as mentionable, and the bot lacks the **Mention Everyone** permission in <#${channel.id}>. Discord will not deliver the ping. Please make the role mentionable or grant the permission to the bot.`,
      });
      return;
    }
  }

  const pool = getPool();
  const announcementRepo = new AnnouncementRepository(pool);
  const reminderRepo = new ReminderRepository(pool);
  const announcementService = new AnnouncementService(
    interaction.client,
    pool,
    announcementRepo,
    reminderRepo,
  );

  // 1. Create draft announcement in database
  const draft = await announcementRepo.createDraft({
    guildId: interaction.guildId,
    creatorId: interaction.user.id,
    title,
    content,
    targetChannelId: channel.id,
    targetRoleId: role?.id ?? null,
    dmBroadcast,
  });

  // 2. If DM broadcast requested, resolve and persist the immutable recipient snapshot
  let recipientCount = 0;
  if (dmBroadcast) {
    try {
      recipientCount = await announcementService.resolveAndPersistRecipientSnapshot(
        draft.id,
        interaction.guildId,
        role?.id ?? null,
      );
    } catch (snapshotErr) {
      logger.error('Failed to resolve and persist announcement recipient snapshot', {
        announcementId: draft.id,
        guildId: interaction.guildId,
        error: snapshotErr instanceof Error ? snapshotErr.message : String(snapshotErr),
      });

      await interaction.editReply({
        content: `❌ Failed to resolve server member recipient snapshot for DM broadcast: ${
          snapshotErr instanceof Error ? snapshotErr.message : 'Unknown error'
        }. Draft has not been queued.`,
      });
      return;
    }
  }

  // 3. Render preview and confirmation controls
  const previewEmbed = announcementService.buildAnnouncementEmbed(
    {
      ...draft,
      totalRecipients: recipientCount,
    },
    false,
  );

  const summaryEmbed = new EmbedBuilder()
    .setTitle('📋 Announcement Preview & Confirmation')
    .setColor(0xfee75c)
    .setDescription(
      'Review your announcement above. Click **Confirm & Queue** below to schedule broadcast delivery, or **Cancel Draft** to discard.',
    )
    .addFields(
      { name: 'Target Channel', value: `<#${channel.id}>`, inline: true },
      { name: 'Target Role', value: role ? `<@&${role.id}>` : '*All Members*', inline: true },
      { name: 'DM Broadcast', value: dmBroadcast ? '✅ Enabled' : '❌ Disabled', inline: true },
      {
        name: 'Eligible DM Recipients',
        value: dmBroadcast ? `${recipientCount} members snapshot` : 'N/A',
        inline: true,
      },
      { name: 'Draft ID', value: `\`${draft.id}\``, inline: true },
    )
    .setFooter({ text: 'This draft will remain idle until you explicitly confirm or cancel it.' });

  const confirmButton = new ButtonBuilder()
    .setCustomId(`ann_confirm:${draft.id}:${interaction.user.id}`)
    .setLabel('Confirm & Queue')
    .setStyle(ButtonStyle.Success)
    .setEmoji('📢');

  const cancelButton = new ButtonBuilder()
    .setCustomId(`ann_cancel:${draft.id}:${interaction.user.id}`)
    .setLabel('Cancel Draft')
    .setStyle(ButtonStyle.Danger)
    .setEmoji('🗑️');

  const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    confirmButton,
    cancelButton,
  );

  await interaction.editReply({
    embeds: [previewEmbed, summaryEmbed],
    components: [actionRow],
  });
};

export const announcementCreateCommand: Command = {
  data: announcementCreateDefinition,
  execute: handleAnnouncementCreate,
};
