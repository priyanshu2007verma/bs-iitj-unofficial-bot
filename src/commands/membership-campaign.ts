import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import type { Command, CommandDefinition, CommandHandler } from './types.js';
import { getPool } from '../database/pool.js';
import { MembershipCampaignRepository } from '../membership-campaign/repositories/membership-campaign.repository.js';
import {
  MembershipCampaignService,
  CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
  buildCampaignLaunchCustomId,
  buildFounderOverrideCustomId,
  CAMPAIGN_LAUNCH_EXPIRY_MS,
} from '../membership-campaign/index.js';
import { checkStaffAuthorization } from '../shared/permissions.js';
import { loadConfig } from '../config/index.js';

export const membershipCampaignDefinition: CommandDefinition = new SlashCommandBuilder()
  .setName('membership-campaign')
  .setDescription('Manage the 7-Day Membership Verification Campaign (Staff only)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('setup')
      .setDescription('Create or reuse the temporary announcement channel without launching'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('preview')
      .setDescription('Preview campaign metrics and eligible members without sending DMs'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('launch')
      .setDescription('Launch the 7-day campaign (requires interactive confirmation)'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('status')
      .setDescription('View live metrics and progress of the active membership campaign'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('review')
      .setDescription('View administrator review list of failed DM deliveries and issues'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('archive')
      .setDescription('Archive or delete the temporary membership announcement channel')
      .addStringOption((opt) =>
        opt
          .setName('action')
          .setDescription('Action to take on the temporary channel')
          .setRequired(true)
          .addChoices(
            { name: 'Archive (hide from members)', value: 'archive' },
            { name: 'Delete permanently', value: 'delete' },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('resend')
      .setDescription('Resend verification DM to a member or manually selected Founder (Staff only)')
      .addUserOption((opt) =>
        opt
          .setName('member')
          .setDescription('The member to send the verification DM to')
          .setRequired(true),
      ),
  );

export const handleMembershipCampaign: CommandHandler = async (
  interaction: ChatInputCommandInteraction,
): Promise<void> => {
  if (!interaction.guild || !interaction.guildId) {
    await interaction.reply({
      content: 'This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  checkStaffAuthorization(interaction);

  const subcommand = interaction.options.getSubcommand();
  const pool = getPool();
  const repo = new MembershipCampaignRepository(pool);
  const config = loadConfig();
  const service = new MembershipCampaignService(pool, repo, config);

  // Subcommand: SETUP
  if (subcommand === 'setup') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (!interaction.client.user) {
      await interaction.editReply({ content: '❌ Discord client user is not ready.' });
      return;
    }

    const { channel, created } = await service.ensureAnnouncementChannel(
      interaction.guild,
      interaction.client.user,
    );

    const message = created
      ? `✅ Successfully created temporary announcement channel <#${channel.id}> (\`${channel.name}\`) with read-only permissions for regular members.`
      : `✅ Reused existing channel <#${channel.id}> (\`${channel.name}\`) and verified its permissions.`;

    await interaction.editReply({ content: message });
    return;
  }

  // Subcommand: PREVIEW
  if (subcommand === 'preview') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const stats = await service.previewCampaign(interaction.guild);

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('📋 7-DAY MEMBERSHIP CAMPAIGN — PREFLIGHT PREVIEW')
      .setDescription(
        `Preflight analysis completed for **${interaction.guild.name}**.\n\n` +
          `### 👥 Member Breakdown:\n` +
          `• **Total Server Members:** ${stats.totalMembers}\n` +
          `• **Eligible for Verification DMs:** **${stats.eligibleCount}** 👑\n` +
          `• **Exempt / Protected Members:** **${stats.exemptCount}** 🛡️\n\n` +
          `### 🛡️ Exemption Details:\n` +
          `• Server Owner: ${stats.exemptBreakdown.serverOwner}\n` +
          `• Bot Owner: ${stats.exemptBreakdown.botOwner}\n` +
          `• Bot Accounts: ${stats.exemptBreakdown.bots}\n` +
          `• Administrators: ${stats.exemptBreakdown.administrators}\n` +
          `• Configured Staff Roles: ${stats.exemptBreakdown.staffRoles}\n\n` +
          `### 📣 Communication Flow:\n` +
          `1. **Public Channel:** \`#${CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME}\` (read-only for members, no public buttons).\n` +
          `2. **Private DMs:** Each eligible member receives an individual DM with private persistent buttons (I WANT TO STAY / I DON'T WANT TO STAY).\n` +
          `3. **Staying:** Confirms membership, removes DM buttons, welcomes member in \`#general\` (zero duplicates).\n` +
          `4. **Leaving:** Shows confirmation prompt in DM, kicks member on confirmation (no public notice).\n` +
          `5. **Daily Reminders:** Public announcement channel only (Days 1–6, Final warning Day 7).\n` +
          `6. **Deadline Action:** Non-responders with delivered DMs are removed; failed DMs enter the Admin Review list.\n\n` +
          `*To launch this campaign, run \`/membership-campaign launch\`.*`,
      )
      .setFooter({ text: 'Preview Only • No DMs Sent • No Server Modifications' })
      .setTimestamp();

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  // Subcommand: LAUNCH
  if (subcommand === 'launch') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const activeCampaign = await repo.getActiveCampaign(interaction.guildId);
    if (activeCampaign) {
      await interaction.editReply({
        content: `❌ An active campaign (ID: \`${activeCampaign.id}\`, Status: \`${activeCampaign.status}\`) is already running in this server.`,
      });
      return;
    }

    const preview = await service.previewCampaign(interaction.guild);
    const timestamp = Date.now();
    const expiryUnix = Math.floor((timestamp + CAMPAIGN_LAUNCH_EXPIRY_MS) / 1000);

    const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(buildCampaignLaunchCustomId('confirm', interaction.user.id, timestamp))
        .setLabel('CONFIRM LAUNCH')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🚀'),
      new ButtonBuilder()
        .setCustomId(buildCampaignLaunchCustomId('cancel', interaction.user.id, timestamp))
        .setLabel('CANCEL')
        .setStyle(ButtonStyle.Secondary),
    );

    const confirmEmbed = new EmbedBuilder()
      .setColor(0xe67e22)
      .setTitle('⚠️ CONFIRM CAMPAIGN LAUNCH')
      .setDescription(
        `You are about to launch the **7-Day Membership Verification Campaign**.\n\n` +
          `### 🚀 Launch Actions:\n` +
          `• Create or configure public channel: \`#${CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME}\`\n` +
          `• Post Day 0 Official Announcement to \`#${CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME}\`\n` +
          `• Schedule 7 daily reminders in \`#${CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME}\`\n` +
          `• Dispatch individual DMs to **${preview.eligibleCount} eligible members**\n` +
          `• 7-day confirmation deadline will begin immediately\n\n` +
          `⏱️ **This confirmation prompt is valid until <t:${expiryUnix}:T> (<t:${expiryUnix}:R>).**\n\n` +
          `**Are you sure you want to proceed?**`,
      )
      .setFooter({ text: 'This action will begin member outreach.' });

    await interaction.editReply({
      embeds: [confirmEmbed],
      components: [confirmRow],
    });
    return;
  }

  // Subcommand: STATUS
  if (subcommand === 'status') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const campaign = await repo.getActiveCampaign(interaction.guildId);
    if (!campaign) {
      await interaction.editReply({
        content:
          'ℹ️ There is currently no active membership campaign in this server. Use `/membership-campaign preview` to inspect eligibility.',
      });
      return;
    }

    const stats = await repo.getCampaignStats(campaign.id);
    const deadlineUnix = campaign.deadlineAt ? Math.floor(campaign.deadlineAt.getTime() / 1000) : 0;
    const startedUnix = campaign.startedAt ? Math.floor(campaign.startedAt.getTime() / 1000) : 0;

    const statusEmbed = new EmbedBuilder()
      .setColor(campaign.status === 'active' ? 0x5865f2 : 0x2ecc71)
      .setTitle('📊 MEMBERSHIP CAMPAIGN STATUS')
      .setDescription(
        `**Campaign ID:** \`${campaign.id}\`\n` +
          `**Status:** \`${campaign.status.toUpperCase()}\`\n` +
          `**Started:** <t:${startedUnix}:R>\n` +
          `**Deadline:** <t:${deadlineUnix}:F> (<t:${deadlineUnix}:R>)\n` +
          `**Announcement Channel:** <#${campaign.announcementChannelId}>\n\n` +
          `### 📈 Live Metrics:\n` +
          `• **Total Eligible Members:** ${stats.totalEligible}\n` +
          `• **Confirmed (Staying):** ${stats.totalConfirmed} ✅\n` +
          `• **Declined (Left):** ${stats.totalDeclined} 🚪\n` +
          `• **Pending Response:** ${stats.totalEligible - stats.totalConfirmed - stats.totalDeclined}\n` +
          `• **Failed DMs (Admin Review Required):** ${stats.totalFailedDms} ⚠️\n` +
          `• **Removed for Non-Response:** ${stats.totalRemovedNonResponse} ❌\n` +
          `• **Protected / Exempt:** ${stats.totalExempt} 🛡️\n\n` +
          `*Run \`/membership-campaign review\` to see users with failed DM deliveries.*`,
      )
      .setFooter({ text: 'Chief Meow • Real-time Monitoring' })
      .setTimestamp();

    await interaction.editReply({ embeds: [statusEmbed] });
    return;
  }

  // Subcommand: REVIEW
  if (subcommand === 'review') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const campaign = await repo.getActiveCampaign(interaction.guildId);
    if (!campaign) {
      await interaction.editReply({
        content: 'ℹ️ No active campaign found to review.',
      });
      return;
    }

    const report = await service.getDetailedReport(campaign.id);

    let failedDmText = 'None. All DMs delivered successfully! 🎉';
    if (report.failedDmMappings.length > 0) {
      failedDmText = report.failedDmMappings
        .slice(0, 20)
        .map((m) => `• <@${m.userId}> (${m.userTag}): \`${m.error ?? 'DM closed'}\``)
        .join('\n');
      if (report.failedDmMappings.length > 20) {
        failedDmText += `\n*...and ${report.failedDmMappings.length - 20} more.*`;
      }
    }

    let failedRemovalText = 'None.';
    if (report.failedRemovalMappings.length > 0) {
      failedRemovalText = report.failedRemovalMappings
        .slice(0, 10)
        .map((m) => `• <@${m.userId}> (${m.userTag}): \`${m.error ?? 'Unknown'}\``)
        .join('\n');
      if (report.failedRemovalMappings.length > 10) {
        failedRemovalText += `\n*...and ${report.failedRemovalMappings.length - 10} more.*`;
      }
    }

    const reviewEmbed = new EmbedBuilder()
      .setColor(0xe74c3c)
      .setTitle('🛡️ MEMBERSHIP CAMPAIGN — ADMINISTRATOR REVIEW')
      .setDescription(
        `Detailed issue report for campaign \`${campaign.id}\`:\n\n` +
          `### ⚠️ Members with Failed DMs (${report.failedDmMappings.length}):\n` +
          `*These members could not be reached via DM (e.g. DMs closed). Per policy, they are **protected** and will NOT be kicked automatically at the deadline. Administrators can manually reach out to them.*\n\n` +
          `${failedDmText}\n\n` +
          `### ⚠️ Failed Removal Attempts (${report.failedRemovalMappings.length}):\n` +
          `${failedRemovalText}`,
      )
      .setFooter({ text: 'Chief Meow Admin Review' })
      .setTimestamp();

    await interaction.editReply({ embeds: [reviewEmbed] });
    return;
  }

  // Subcommand: ARCHIVE
  if (subcommand === 'archive') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const action = interaction.options.getString('action', true) as 'archive' | 'delete';

    try {
      const result = await service.archiveAnnouncementChannel(interaction.guild, action);
      await interaction.editReply({
        content: `✅ Successfully ${action === 'delete' ? 'deleted' : 'archived'} temporary channel \`#${result.channelName}\`.`,
      });
    } catch (archiveErr) {
      const msg = archiveErr instanceof Error ? archiveErr.message : String(archiveErr);
      await interaction.editReply({
        content: `❌ Could not archive channel: ${msg}`,
      });
    }
    return;
  }

  // Subcommand: RESEND
  if (subcommand === 'resend') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetUser = interaction.options.getUser('member', true);
    const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) {
      await interaction.editReply({
        content: '❌ Selected member is not currently in this server.',
      });
      return;
    }

    if (targetMember.user.bot) {
      await interaction.editReply({
        content: '❌ Cannot send verification DMs to bot accounts.',
      });
      return;
    }

    const activeCampaign = await repo.getActiveCampaign(interaction.guildId);
    if (!activeCampaign) {
      await interaction.editReply({
        content: '❌ There is no active membership campaign running in this server.',
      });
      return;
    }

    // Check if member already has a final decision
    const existingMember = await repo.getMember(activeCampaign.id, targetMember.id);
    if (
      existingMember &&
      (existingMember.status === 'confirmed' || existingMember.status === 'declined')
    ) {
      await interaction.editReply({
        content: `❌ <@${targetMember.id}> has already made a decision for this campaign (**${existingMember.status.toUpperCase()}**). Existing decisions cannot be altered.`,
      });
      return;
    }

    const isFounder = service.isMemberFounder(targetMember, interaction.guild);

    if (isFounder) {
      // Founders require explicit confirmation
      const timestamp = Date.now();
      const deadlineUnix = activeCampaign.deadlineAt
        ? Math.floor(activeCampaign.deadlineAt.getTime() / 1000)
        : 0;

      const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            buildFounderOverrideCustomId(
              'confirm',
              interaction.user.id,
              targetMember.id,
              timestamp,
            ),
          )
          .setLabel('CONFIRM & SEND DM')
          .setStyle(ButtonStyle.Danger)
          .setEmoji('👑'),
        new ButtonBuilder()
          .setCustomId(
            buildFounderOverrideCustomId(
              'cancel',
              interaction.user.id,
              targetMember.id,
              timestamp,
            ),
          )
          .setLabel('CANCEL')
          .setStyle(ButtonStyle.Secondary),
      );

      const confirmEmbed = new EmbedBuilder()
        .setColor(0xe67e22)
        .setTitle('⚠️ CONFIRM FOUNDER VERIFICATION OVERRIDE')
        .setDescription(
          `You are about to send a targeted membership verification DM to **Founder** <@${targetMember.id}> (${targetMember.user.tag}).\n\n` +
            `### 🛡️ Founder Protection Rules:\n` +
            `• **Manual Override:** Recorded as a manually initiated Founder verification.\n` +
            `• **Immunity Preserved:** The Founder remains protected and will **NEVER** be automatically kicked by the campaign deadline.\n` +
            `• **Voluntary Opt-Out:** If the Founder selects **I DON'T WANT TO STAY**, their decision is recorded, but they will **not** be automatically kicked.\n` +
            `• **Original Deadline:** The original campaign deadline remains unchanged (<t:${deadlineUnix}:F>).\n\n` +
            `**Are you sure you want to send the verification DM to this Founder?**`,
        )
        .setFooter({ text: 'Chief Meow • Founder Verification Override' });

      await interaction.editReply({
        embeds: [confirmEmbed],
        components: [confirmRow],
      });
      return;
    }

    // Regular member resend
    const result = await service.resendVerificationDm(activeCampaign, targetMember);
    if (result.success) {
      await interaction.editReply({
        content: `✅ Successfully resent membership verification DM to <@${targetMember.id}>.`,
      });
    } else {
      await interaction.editReply({
        content: `⚠️ Failed to deliver DM to <@${targetMember.id}> (${result.error ?? 'DMs closed'}). They have been recorded with failed DM status.`,
      });
    }
    return;
  }
};

export const membershipCampaignCommand: Command = {
  data: membershipCampaignDefinition,
  execute: handleMembershipCampaign,
};
