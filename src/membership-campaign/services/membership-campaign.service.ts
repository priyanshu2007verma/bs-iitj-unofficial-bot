import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Guild,
  GuildMember,
  MessageFlags,
  PermissionFlagsBits,
  TextChannel,
  User,
} from 'discord.js';
import type { Pool } from 'pg';
import { MembershipCampaignRepository } from '../repositories/membership-campaign.repository.js';
import type {
  CampaignDetailedReport,
  CampaignPreviewStats,
  MembershipCampaign,
  ParsedCampaignLaunchCustomId,
  ParsedFounderOverrideCustomId,
  ParsedMembershipVerificationCustomId,
} from '../types.js';
import {
  buildMembershipVerificationCustomId,
  CAMPAIGN_LAUNCH_EXPIRY_MS,
} from '../types.js';
import { logger } from '../../shared/logger.js';
import { checkStaffAuthorization } from '../../shared/permissions.js';
import type { Config } from '../../config/index.js';

export const CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME = '🔔・membership-update';

const activeGuildLaunches = new Set<string>();

export function clearActiveGuildLaunchesForTest(): void {
  activeGuildLaunches.clear();
}

let activeMembershipCampaignServiceInstance: MembershipCampaignService | null = null;

export function getActiveMembershipCampaignService(): MembershipCampaignService | null {
  return activeMembershipCampaignServiceInstance;
}

export function setActiveMembershipCampaignService(
  service: MembershipCampaignService | null,
): void {
  activeMembershipCampaignServiceInstance = service;
}

export class MembershipCampaignService {
  private autoCheckerTimer: NodeJS.Timeout | null = null;
  private isChecking = false;
  readonly announcedInUpdateCache = new Set<string>();

  constructor(
    private readonly pool: Pool,
    private readonly repo: MembershipCampaignRepository,
    private readonly config?: Config,
  ) {}

  /**
   * Starts periodic background checker for daily reminders and deadline processing.
   */
  startAutoChecker(client: Client, intervalMs = 30000): void {
    if (this.autoCheckerTimer) return;
    logger.info('[MEMBERSHIP_CAMPAIGN] Starting background campaign checker', { intervalMs });
    this.autoCheckerTimer = setInterval(async () => {
      if (this.isChecking) return;
      this.isChecking = true;
      try {
        await this.processScheduledReminders(client);

        const activeRes = await this.pool.query<{ id: string }>(
          `SELECT id FROM public.membership_campaigns WHERE status = 'active' AND deadline_at <= NOW();`,
        );
        for (const row of activeRes.rows) {
          await this.processDeadlineRemovals(client, row.id);
        }
      } catch (err) {
        logger.error('[MEMBERSHIP_CAMPAIGN] Error in background auto-checker tick', err);
      } finally {
        this.isChecking = false;
      }
    }, intervalMs);
  }

  /**
   * Stops periodic background checker.
   */
  stopAutoChecker(): void {
    if (this.autoCheckerTimer) {
      clearInterval(this.autoCheckerTimer);
      this.autoCheckerTimer = null;
      logger.info('[MEMBERSHIP_CAMPAIGN] Background campaign checker stopped');
    }
  }

  /**
   * Evaluates whether a guild member is recognized as a Founder.
   */
  isMemberFounder(member: GuildMember, guild: Guild): boolean {
    if (member?.id && guild?.ownerId && member.id === guild.ownerId) {
      return true;
    }
    const rolesCache = member?.roles?.cache;
    if (!rolesCache) return false;

    if (typeof (rolesCache as { some?: unknown }).some === 'function') {
      return (
        rolesCache as {
          some: (fn: (r: { id: string; name?: string }) => boolean) => boolean;
        }
      ).some(
        (role) =>
          Boolean(role.name && role.name.toLowerCase().includes('founder')) ||
          role.id === '1538766430751694848',
      );
    }

    // Fallback for Map or Iterable cache
    if (typeof rolesCache.values === 'function') {
      for (const role of rolesCache.values()) {
        if (
          (role && typeof role.name === 'string' && role.name.toLowerCase().includes('founder')) ||
          role?.id === '1538766430751694848'
        ) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Evaluates whether a guild member is exempt from the verification campaign.
   */
  isMemberExempt(member: GuildMember, guild: Guild): { isExempt: boolean; reason: string | null } {
    if (member.user.bot) {
      return { isExempt: true, reason: 'bot_account' };
    }

    if (member.id && guild.ownerId && member.id === guild.ownerId) {
      return { isExempt: true, reason: 'server_owner' };
    }

    if (this.config?.BOT_OWNER_ID && member.id === this.config.BOT_OWNER_ID) {
      return { isExempt: true, reason: 'bot_owner' };
    }

    if (process.env.BOT_OWNER_ID && member.id === process.env.BOT_OWNER_ID) {
      return { isExempt: true, reason: 'bot_owner' };
    }

    if (member.permissions.has(PermissionFlagsBits.Administrator)) {
      return { isExempt: true, reason: 'administrator' };
    }

    if (member.permissions.has(PermissionFlagsBits.ManageGuild)) {
      return { isExempt: true, reason: 'manage_guild' };
    }

    const staffRoleId = process.env.DISCORD_STAFF_ROLE_ID;
    if (staffRoleId && member.roles.cache.has(staffRoleId)) {
      return { isExempt: true, reason: 'staff_role' };
    }

    if (this.isMemberFounder(member, guild)) {
      return { isExempt: true, reason: 'founder' };
    }

    return { isExempt: false, reason: null };
  }

  /**
   * Generates a preview of the campaign without mutating database or sending DMs.
   */
  async previewCampaign(guild: Guild): Promise<CampaignPreviewStats> {
    const members = await guild.members.fetch();
    let bots = 0;
    let serverOwner = 0;
    let botOwner = 0;
    let staffRoles = 0;
    let administrators = 0;
    const eligibleUserIds: string[] = [];

    for (const member of members.values()) {
      const { isExempt, reason } = this.isMemberExempt(member, guild);
      if (isExempt) {
        if (reason === 'bot_account') bots++;
        else if (reason === 'server_owner') serverOwner++;
        else if (reason === 'bot_owner') botOwner++;
        else if (reason === 'administrator') administrators++;
        else if (
          reason === 'staff_role' ||
          reason === 'manage_guild' ||
          reason === 'founder'
        )
          staffRoles++;
      } else {
        eligibleUserIds.push(member.id);
      }
    }

    const exemptCount = bots + serverOwner + botOwner + staffRoles + administrators;

    return {
      guildId: guild.id,
      totalMembers: members.size,
      exemptCount,
      exemptBreakdown: {
        serverOwner,
        botOwner,
        bots,
        staffRoles,
        administrators,
      },
      eligibleCount: eligibleUserIds.length,
      eligibleUserIds,
    };
  }

  /**
   * Finds or creates the dedicated public announcement channel.
   * Configures channel permissions so members can view but cannot send messages.
   * Authorized staff retain message sending and viewing permissions.
   */
  async ensureAnnouncementChannel(
    guild: Guild,
    clientUser: User,
  ): Promise<{ channel: TextChannel; created: boolean }> {
    const existing = guild.channels.cache.find(
      (c) => c.name === CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME && c.type === ChannelType.GuildText,
    ) as TextChannel | undefined;

    if (existing) {
      try {
        if (typeof existing.permissionOverwrites?.edit === 'function') {
          await existing.permissionOverwrites.edit(guild.roles.everyone.id, {
            ViewChannel: true,
            ReadMessageHistory: true,
            SendMessages: false,
            AddReactions: false,
            CreatePublicThreads: false,
            CreatePrivateThreads: false,
            SendMessagesInThreads: false,
          });

          const staffRoleId = process.env.DISCORD_STAFF_ROLE_ID;
          if (staffRoleId && guild.roles.cache.has(staffRoleId)) {
            await existing.permissionOverwrites.edit(staffRoleId, {
              ViewChannel: true,
              ReadMessageHistory: true,
              SendMessages: true,
              EmbedLinks: true,
            });
          }
        }
      } catch (err) {
        logger.warn(
          '[MEMBERSHIP_CAMPAIGN] Failed to update permission overwrites on existing channel',
          { error: err instanceof Error ? err.message : String(err) },
        );
      }
      return { channel: existing, created: false };
    }

    const permissionOverwrites = [
      {
        id: guild.roles.everyone.id,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.AddReactions,
          PermissionFlagsBits.CreatePublicThreads,
          PermissionFlagsBits.CreatePrivateThreads,
          PermissionFlagsBits.SendMessagesInThreads,
        ],
      },
      {
        id: clientUser.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels,
        ],
      },
    ];

    const staffRoleId = process.env.DISCORD_STAFF_ROLE_ID;
    if (staffRoleId && guild.roles.cache.has(staffRoleId)) {
      permissionOverwrites.push({
        id: staffRoleId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ],
        deny: [],
      });
    }

    const channel = await guild.channels.create({
      name: CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME,
      type: ChannelType.GuildText,
      topic: 'Official 7-Day Membership Verification Campaign Announcements & Updates',
      permissionOverwrites,
    });

    return { channel, created: true };
  }

  /**
   * Finds the general chat channel for welcome announcements.
   */
  findGeneralChannel(guild: Guild): TextChannel | null {
    if (guild.systemChannel && guild.systemChannel.type === ChannelType.GuildText) {
      return guild.systemChannel;
    }
    const general = guild.channels.cache.find(
      (c) =>
        c.type === ChannelType.GuildText &&
        (c.name === 'general' || c.name === 'chat' || c.name === 'main'),
    ) as TextChannel | undefined;
    return general ?? null;
  }

  /**
   * Launches a new 7-day membership verification campaign.
   */
  async launchCampaign(guild: Guild, actorId: string, client: Client): Promise<MembershipCampaign> {
    const existingActive = await this.repo.getActiveCampaign(guild.id);
    if (existingActive) {
      throw new Error(
        `An active or pending campaign (ID: ${existingActive.id}, Status: ${existingActive.status}) is already running in this server.`,
      );
    }

    if (!client.user) {
      throw new Error('Discord client is not ready.');
    }

    // 1. Ensure public announcement channel exists
    const { channel: announcementChannel } = await this.ensureAnnouncementChannel(
      guild,
      client.user,
    );
    const generalChannel = this.findGeneralChannel(guild);

    // 2. Fetch and categorize guild members
    const members = await guild.members.fetch();
    const campaignMembersToAdd: Array<{
      campaignId: string;
      guildId: string;
      userId: string;
      userTag: string;
      isExempt: boolean;
      exemptionReason?: string | null;
      status: import('../types.js').MemberCampaignStatus;
    }> = [];

    const now = new Date();
    const deadlineAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    let eligibleCount = 0;
    let exemptCount = 0;

    for (const member of members.values()) {
      const { isExempt, reason } = this.isMemberExempt(member, guild);
      if (isExempt) {
        exemptCount++;
        campaignMembersToAdd.push({
          campaignId: '', // placeholder, assigned after campaign creation
          guildId: guild.id,
          userId: member.id,
          userTag: member.user.tag || member.displayName,
          isExempt: true,
          exemptionReason: reason,
          status: 'exempt',
        });
      } else {
        eligibleCount++;
        campaignMembersToAdd.push({
          campaignId: '',
          guildId: guild.id,
          userId: member.id,
          userTag: member.user.tag || member.displayName,
          isExempt: false,
          exemptionReason: null,
          status: 'pending',
        });
      }
    }

    // 3. Create campaign record in database
    const campaign = await this.repo.createCampaign({
      guildId: guild.id,
      createdBy: actorId,
      status: 'active',
      announcementChannelId: announcementChannel.id,
      generalChannelId: generalChannel?.id ?? null,
      startedAt: now,
      deadlineAt,
      totalEligible: eligibleCount,
      totalExempt: exemptCount,
    });

    // 4. Batch insert campaign members
    for (const m of campaignMembersToAdd) {
      m.campaignId = campaign.id;
    }
    await this.repo.addMembers(campaignMembersToAdd);

    // 5. Create 8 scheduled reminders (Day 0 to Day 7)
    const remindersToCreate: Array<{
      campaignId: string;
      guildId: string;
      dayIndex: number;
      scheduledAt: Date;
    }> = [];

    for (let day = 0; day <= 7; day++) {
      const scheduledAt = new Date(now.getTime() + day * 24 * 60 * 60 * 1000);
      remindersToCreate.push({
        campaignId: campaign.id,
        guildId: guild.id,
        dayIndex: day,
        scheduledAt,
      });
    }
    await this.repo.createReminders(remindersToCreate);

    // 6. Publish Day 0 Announcement to #membership-update
    const deadlineUnix = Math.floor(deadlineAt.getTime() / 1000);
    const day0Embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle('🔔 CHIEF MEOW — 7-DAY MEMBERSHIP VERIFICATION ANNOUNCEMENT')
      .setDescription(
        `**Attention all members of ${guild.name}**\n\n` +
          `Our server is transitioning into a **private, active-members-only community**.\n\n` +
          `### 📋 What you need to know:\n` +
          `• Every non-exempt member must confirm their intention to stay.\n` +
          `• **Individual Private DMs:** Each member will receive an individual direct message from **Chief Meow** containing their personal verification options.\n` +
          `• **7-Day Deadline:** You have exactly 7 days to make your decision (Deadline: <t:${deadlineUnix}:F>, <t:${deadlineUnix}:R>).\n` +
          `• **Action on Non-Response:** Members who actively decline or fail to respond by the deadline will be removed from the server.\n` +
          `• **Private Decision Buttons:** The decision buttons exist **ONLY in your private DMs**. There are no verification buttons in this or any public channel.\n\n` +
          `*Please check your Direct Messages from Chief Meow and select your choice.*`,
      )
      .setFooter({
        text: 'Chief Meow Membership Verification System • DM-based Verification Only',
      })
      .setTimestamp(now);

    const announcementMsg = await announcementChannel.send({ embeds: [day0Embed] });
    await this.repo.updateCampaign(campaign.id, {
      announcementMessageId: announcementMsg.id,
    });

    // Mark Day 0 reminder as published
    const dueReminders = await this.repo.getDuePendingReminders(new Date(now.getTime() + 1000));
    const day0Reminder = dueReminders.find((r) => r.campaignId === campaign.id && r.dayIndex === 0);
    if (day0Reminder) {
      await this.repo.markReminderPublished(day0Reminder.id, announcementMsg.id);
    }

    logger.info('[MEMBERSHIP_CAMPAIGN] Campaign launched successfully', {
      campaignId: campaign.id,
      guildId: guild.id,
      eligibleCount,
      exemptCount,
      deadlineAt: deadlineAt.toISOString(),
    });

    // 7. Trigger async DM dispatch
    void this.dispatchDmsForCampaign(campaign.id, guild, client);

    return campaign;
  }

  /**
   * Constructs and delivers the standard membership verification DM with persistent buttons.
   */
  async sendVerificationDmToUser(
    user: User,
    guildName: string,
    campaignId: string,
  ): Promise<{ success: boolean; messageId?: string; channelId?: string; error?: string }> {
    const stayCustomId = buildMembershipVerificationCustomId('stay', campaignId, user.id);
    const leaveCustomId = buildMembershipVerificationCustomId('leave', campaignId, user.id);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(stayCustomId)
        .setLabel('I WANT TO STAY')
        .setStyle(ButtonStyle.Success)
        .setEmoji('👑'),
      new ButtonBuilder()
        .setCustomId(leaveCustomId)
        .setLabel("I DON'T WANT TO STAY")
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🚪'),
    );

    const dmEmbed = new EmbedBuilder()
      .setColor(0xf1c40f)
      .setTitle('👑 IMPORTANT: CONFIRM YOUR MEMBERSHIP')
      .setDescription(
        `Our server **${guildName}** is transitioning into a private community exclusively for members who want to remain part of it.\n\n` +
          `You have **7 days** to confirm your decision.\n\n` +
          `**Do you want to keep your place in the server?**`,
      )
      .setFooter({
        text: 'Chief Meow • Persistent & Private Verification (Buttons work exclusively for you)',
      });

    try {
      const dmMessage = await user.send({
        embeds: [dmEmbed],
        components: [row],
      });
      return { success: true, messageId: dmMessage.id, channelId: dmMessage.channelId };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      return { success: false, error: errorMsg };
    }
  }

  /**
   * Resends verification DM to an individual regular member.
   */
  async resendVerificationDm(
    campaign: MembershipCampaign,
    member: GuildMember,
  ): Promise<{ success: boolean; error?: string }> {
    // 1. Ensure member record exists in DB
    const existing = await this.repo.getMember(campaign.id, member.id);
    if (!existing) {
      await this.repo.upsertMember({
        campaignId: campaign.id,
        guildId: campaign.guildId,
        userId: member.id,
        userTag: member.user.tag || member.displayName,
        isExempt: false,
        exemptionReason: null,
        status: 'pending',
      });
    }

    // 2. Deliver the DM
    const dmResult = await this.sendVerificationDmToUser(
      member.user,
      member.guild.name,
      campaign.id,
    );

    // 3. Update delivery tracking
    await this.repo.updateMemberDmDelivery(
      campaign.id,
      member.id,
      dmResult.success ? 'delivered' : 'failed',
      dmResult.messageId,
      dmResult.channelId,
      dmResult.error,
    );

    return dmResult;
  }

  /**
   * Asynchronously dispatches individual verification DMs with rate-limit pacing.
   */
  async dispatchDmsForCampaign(campaignId: string, guild: Guild, client: Client): Promise<void> {
    const pendingMembers = await this.repo.getPendingDmMembers(campaignId);
    logger.info('[MEMBERSHIP_CAMPAIGN] Starting DM dispatch batch', {
      campaignId,
      pendingCount: pendingMembers.length,
    });

    for (const memberRecord of pendingMembers) {
      try {
        const user = await client.users.fetch(memberRecord.userId).catch(() => null);
        if (!user) {
          await this.repo.updateMemberDmDelivery(
            campaignId,
            memberRecord.userId,
            'failed',
            undefined,
            undefined,
            'User account not found on Discord',
          );
          continue;
        }

        const dmResult = await this.sendVerificationDmToUser(user, guild.name, campaignId);

        await this.repo.updateMemberDmDelivery(
          campaignId,
          user.id,
          dmResult.success ? 'delivered' : 'failed',
          dmResult.messageId,
          dmResult.channelId,
          dmResult.error,
        );

        // Pacing delay (150ms) to respect Discord rate limits
        await new Promise((res) => setTimeout(res, 150));
      } catch (dmErr) {
        const errorMsg = dmErr instanceof Error ? dmErr.message : String(dmErr);
        logger.warn('[MEMBERSHIP_CAMPAIGN] Failed to deliver DM to user', {
          campaignId,
          userId: memberRecord.userId,
          error: errorMsg,
        });

        await this.repo.updateMemberDmDelivery(
          campaignId,
          memberRecord.userId,
          'failed',
          undefined,
          undefined,
          errorMsg,
        );
      }
    }

    logger.info('[MEMBERSHIP_CAMPAIGN] DM dispatch batch complete', { campaignId });
  }

  /**
   * Handles persistent button interactions for the membership campaign.
   */
  async handleButtonInteraction(
    interaction: import('discord.js').ButtonInteraction,
    parsed: ParsedMembershipVerificationCustomId,
    client: Client,
  ): Promise<void> {
    const { action, campaignId, targetUserId } = parsed;

    // 1. Verify intended recipient
    if (interaction.user.id !== targetUserId) {
      await interaction.reply({
        content: '❌ This membership verification prompt was issued for another member.',
        ephemeral: true,
      });
      return;
    }

    // 2. Query campaign
    const campaign = await this.repo.getCampaignById(campaignId);
    if (!campaign) {
      await interaction.reply({
        content: '❌ Verification campaign not found.',
        ephemeral: true,
      });
      return;
    }

    if (campaign.status !== 'active') {
      await interaction.reply({
        content: '❌ This verification campaign is no longer active or the deadline has passed.',
        ephemeral: true,
      });
      return;
    }

    // 3. Query member record
    const member = await this.repo.getMember(campaignId, targetUserId);
    if (!member) {
      await interaction.reply({
        content: '❌ Member campaign record not found.',
        ephemeral: true,
      });
      return;
    }

    // Handle Cancel action: restore original DM buttons
    if (action === 'cancel') {
      const stayCustomId = buildMembershipVerificationCustomId('stay', campaignId, targetUserId);
      const leaveCustomId = buildMembershipVerificationCustomId('leave', campaignId, targetUserId);

      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(stayCustomId)
          .setLabel('I WANT TO STAY')
          .setStyle(ButtonStyle.Success)
          .setEmoji('👑'),
        new ButtonBuilder()
          .setCustomId(leaveCustomId)
          .setLabel("I DON'T WANT TO STAY")
          .setStyle(ButtonStyle.Danger)
          .setEmoji('🚪'),
      );

      const dmEmbed = new EmbedBuilder()
        .setColor(0xf1c40f)
        .setTitle('👑 IMPORTANT: CONFIRM YOUR MEMBERSHIP')
        .setDescription(
          `Our server is transitioning into a private community exclusively for members who want to remain part of it.\n\n` +
            `You have **7 days** to confirm your decision.\n\n` +
            `**Do you want to keep your place in the server?**`,
        )
        .setFooter({
          text: 'Chief Meow • Persistent & Private Verification',
        });

      await interaction.update({
        embeds: [dmEmbed],
        components: [row],
      });
      return;
    }

    // Handle Stay action
    if (action === 'stay') {
      if (member.status === 'confirmed') {
        // Safe retry of any pending channel announcements if previously interrupted
        await this.publishMemberConfirmationToChannels(campaign, targetUserId, client);
        await interaction.reply({
          content: '✅ You have already confirmed your membership! You are all set.',
          ephemeral: true,
        });
        return;
      }

      // Record confirmation in DB
      await this.repo.confirmMember(campaignId, targetUserId);

      // Disable/update DM message
      const confirmedEmbed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('✅ MEMBERSHIP CONFIRMED')
        .setDescription(
          `Thank you, <@${targetUserId}>! Your membership has been confirmed.\n\n` +
            `You have secured your place in our private community. 👑`,
        )
        .setFooter({ text: 'Chief Meow • Verified Member' })
        .setTimestamp();

      await interaction.update({
        embeds: [confirmedEmbed],
        components: [], // Remove all buttons
      });

      // Publish confirmation in TWO channels: #general and 🔔・membership-update
      await this.publishMemberConfirmationToChannels(campaign, targetUserId, client);
      return;
    }

    // Handle Leave action: show final confirmation step in DM
    if (action === 'leave') {
      const confirmLeaveId = buildMembershipVerificationCustomId(
        'leave_confirm',
        campaignId,
        targetUserId,
      );
      const cancelId = buildMembershipVerificationCustomId('cancel', campaignId, targetUserId);

      const confirmRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(confirmLeaveId)
          .setLabel('CONFIRM LEAVE')
          .setStyle(ButtonStyle.Danger)
          .setEmoji('⚠️'),
        new ButtonBuilder()
          .setCustomId(cancelId)
          .setLabel('CANCEL')
          .setStyle(ButtonStyle.Secondary),
      );

      const warningEmbed = new EmbedBuilder()
        .setColor(0xed4245)
        .setTitle('⚠️ ARE YOU SURE YOU WANT TO LEAVE?')
        .setDescription(
          `This action is permanent and cannot be undone.\n\n` +
            `If you confirm, **you will be removed from the server immediately**.\n\n` +
            `Click **CONFIRM LEAVE** to proceed or **CANCEL** to keep your membership.`,
        )
        .setFooter({ text: 'Chief Meow • Departure Confirmation' });

      await interaction.update({
        embeds: [warningEmbed],
        components: [confirmRow],
      });
      return;
    }

    // Handle Leave Confirm action
    if (action === 'leave_confirm') {
      await this.repo.declineMember(campaignId, targetUserId);

      const guild = await client.guilds.fetch(campaign.guildId).catch(() => null);
      const guildMember = guild ? await guild.members.fetch(targetUserId).catch(() => null) : null;
      const isFounder =
        (guild && guildMember ? this.isMemberFounder(guildMember, guild) : false) ||
        member.exemptionReason === 'founder_manual_override';

      if (isFounder) {
        const founderGoodbyeEmbed = new EmbedBuilder()
          .setColor(0x95a5a6)
          .setTitle('👋 YOU HAVE CHOSEN TO LEAVE')
          .setDescription(
            `Your decision has been recorded as **I DON'T WANT TO STAY**.\n\n` +
              `As a Founder / protected member, you are **not** automatically removed from the server by Chief Meow. You may leave at your own discretion or coordinate with an administrator.`,
          )
          .setFooter({ text: 'Chief Meow • Founder Verification' })
          .setTimestamp();

        await interaction.update({
          embeds: [founderGoodbyeEmbed],
          components: [],
        });

        await this.repo.recordRemovalResult(
          campaignId,
          targetUserId,
          'skipped',
          'Founder / protected member: automatic removal disabled',
          'declined',
        );
        return;
      }

      const goodbyeEmbed = new EmbedBuilder()
        .setColor(0x95a5a6)
        .setTitle('👋 YOU HAVE LEFT THE SERVER')
        .setDescription(
          `You have confirmed your departure and have been removed from the server.\n\n` +
            `Thank you for being part of our community, and we wish you all the best!`,
        )
        .setFooter({ text: 'Chief Meow • Departure Complete' })
        .setTimestamp();

      await interaction.update({
        embeds: [goodbyeEmbed],
        components: [],
      });

      // Remove from guild
      try {
        if (guildMember) {
          await guildMember.kick('Membership verification campaign: user opted out');
          await this.repo.recordRemovalResult(
            campaignId,
            targetUserId,
            'success',
            undefined,
            'declined',
          );
        } else {
          await this.repo.recordRemovalResult(
            campaignId,
            targetUserId,
            'skipped',
            'Member already left guild',
            'declined',
          );
        }
      } catch (kickErr) {
        const errMessage = kickErr instanceof Error ? kickErr.message : String(kickErr);
        logger.error('[MEMBERSHIP_CAMPAIGN] Failed to kick voluntary departure member', {
          campaignId,
          targetUserId,
          error: errMessage,
        });
        await this.repo.recordRemovalResult(
          campaignId,
          targetUserId,
          'failed',
          errMessage,
          'declined',
        );
      }
      return;
    }
  }

  /**
   * Handles persistent button interactions for campaign launch confirmation (/membership-campaign launch).
   */
  async handleLaunchConfirmationInteraction(
    interaction: ButtonInteraction,
    parsed: ParsedCampaignLaunchCustomId,
    client: Client,
  ): Promise<void> {
    const { action, actorId, timestamp } = parsed;

    // 1. Check if used in guild
    if (!interaction.guild || !interaction.guildId) {
      await interaction.reply({
        content: '❌ Campaign launch can only be confirmed inside a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // 2. Only the initiating administrator can confirm or cancel
    if (interaction.user.id !== actorId) {
      await interaction.reply({
        content: '❌ Only the administrator who initiated this launch command can confirm or cancel it.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // 3. Re-verify staff authorization
    try {
      checkStaffAuthorization(interaction);
    } catch {
      await interaction.reply({
        content:
          '❌ You do not have permission to execute this staff command. Administrator or Manage Server permission required.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // 4. Check if confirmation prompt has expired (15 minutes)
    const now = Date.now();
    if (now - timestamp > CAMPAIGN_LAUNCH_EXPIRY_MS) {
      await interaction.update({
        content:
          '⏱️ Campaign launch confirmation has expired (valid for 15 minutes). No campaign was launched. You can rerun `/membership-campaign launch` when ready.',
        embeds: [],
        components: [],
      });
      return;
    }

    // 5. Handle Cancel
    if (action === 'cancel') {
      await interaction.update({
        content: '❌ Campaign launch has been cancelled. No changes were made.',
        embeds: [],
        components: [],
      });
      return;
    }

    // 6. Handle Confirm
    if (activeGuildLaunches.has(interaction.guildId)) {
      await interaction.reply({
        content:
          '⏳ A campaign launch is already currently in progress for this server. Please wait...',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Acquire guild launch lock synchronously before any async operations
    activeGuildLaunches.add(interaction.guildId);

    try {
      // Check if active campaign already exists
      const existingActive = await this.repo.getActiveCampaign(interaction.guildId);
      if (existingActive) {
        await interaction.update({
          content: `❌ An active campaign (ID: \`${existingActive.id}\`, Status: \`${existingActive.status}\`) is already running in this server.`,
          embeds: [],
          components: [],
        });
        return;
      }

      // Promptly acknowledge interaction to satisfy Discord's 3-second lifecycle
      await interaction.update({
        content: '⏳ Initializing campaign, configuring channel, and starting DM dispatch...',
        embeds: [],
        components: [],
      });

      const campaign = await this.launchCampaign(
        interaction.guild,
        interaction.user.id,
        client,
      );

      const deadlineUnix = campaign.deadlineAt
        ? Math.floor(campaign.deadlineAt.getTime() / 1000)
        : 0;

      const launchedEmbed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('✅ 7-DAY MEMBERSHIP CAMPAIGN LAUNCHED')
        .setDescription(
          `The membership verification campaign is now **active**.\n\n` +
            `• **Campaign ID:** \`${campaign.id}\`\n` +
            `• **Announcement Channel:** <#${campaign.announcementChannelId}>\n` +
            `• **Eligible Members Targeted:** ${campaign.totalEligible}\n` +
            `• **Protected / Exempt Members:** ${campaign.totalExempt}\n` +
            `• **Deadline:** <t:${deadlineUnix}:F> (<t:${deadlineUnix}:R>)\n\n` +
            `*Individual DMs are being delivered in the background. Use \`/membership-campaign status\` to monitor progress.*`,
        )
        .setFooter({ text: 'Chief Meow • Campaign Active' })
        .setTimestamp();

      await interaction.editReply({
        content: null,
        embeds: [launchedEmbed],
        components: [],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('[MEMBERSHIP_CAMPAIGN] Failed to launch campaign from interaction', err);
      if (interaction.replied || interaction.deferred) {
        await interaction.editReply({
          content: `❌ Failed to launch campaign: ${msg}`,
          embeds: [],
          components: [],
        });
      } else {
        await interaction.reply({
          content: `❌ Failed to launch campaign: ${msg}`,
          flags: MessageFlags.Ephemeral,
        });
      }
    } finally {
      activeGuildLaunches.delete(interaction.guildId);
    }
  }

  /**
   * Handles interactive confirmation buttons for Founder verification override.
   */
  async handleFounderOverrideButtonInteraction(
    interaction: ButtonInteraction,
    parsed: ParsedFounderOverrideCustomId,
    _client: Client,
  ): Promise<void> {
    const { action, actorId, targetUserId, timestamp } = parsed;

    if (!interaction.guild || !interaction.guildId) {
      await interaction.reply({
        content: '❌ Founder verification can only be managed inside a server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (interaction.user.id !== actorId) {
      await interaction.reply({
        content: '❌ Only the administrator who initiated this resend command can confirm or cancel it.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      checkStaffAuthorization(interaction);
    } catch {
      await interaction.reply({
        content:
          '❌ You do not have permission to execute this staff command. Administrator or Manage Server permission required.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const now = Date.now();
    if (now - timestamp > CAMPAIGN_LAUNCH_EXPIRY_MS) {
      await interaction.update({
        content:
          '⏱️ Founder verification confirmation prompt has expired (valid for 15 minutes). No DM was sent. You can rerun `/membership-campaign resend` when ready.',
        embeds: [],
        components: [],
      });
      return;
    }

    if (action === 'cancel') {
      await interaction.update({
        content: '❌ Founder verification has been cancelled. No DM was sent.',
        embeds: [],
        components: [],
      });
      return;
    }

    // Action === 'confirm'
    await interaction.update({
      content: '⏳ Initializing Founder verification override and sending DM...',
      embeds: [],
      components: [],
    });

    const campaign = await this.repo.getActiveCampaign(interaction.guildId);
    if (!campaign) {
      await interaction.editReply({
        content: '❌ No active campaign running in this server.',
      });
      return;
    }

    const targetMember = await interaction.guild.members.fetch(targetUserId).catch(() => null);
    if (!targetMember) {
      await interaction.editReply({
        content: '❌ Founder member not found in the server.',
      });
      return;
    }

    // Prevent overwriting prior final decision
    const existingMember = await this.repo.getMember(campaign.id, targetUserId);
    if (
      existingMember &&
      (existingMember.status === 'confirmed' || existingMember.status === 'declined')
    ) {
      await interaction.editReply({
        content: `❌ <@${targetUserId}> has already made a decision for this campaign (**${existingMember.status.toUpperCase()}**). Existing decisions cannot be altered.`,
      });
      return;
    }

    // 1. Record / upsert Founder in DB with is_exempt = true, status = pending, exemption_reason = founder_manual_override
    await this.repo.upsertMember({
      campaignId: campaign.id,
      guildId: interaction.guildId,
      userId: targetMember.id,
      userTag: targetMember.user.tag || targetMember.displayName,
      isExempt: true,
      exemptionReason: 'founder_manual_override',
      status: 'pending',
    });

    // 2. Deliver the DM
    const dmResult = await this.sendVerificationDmToUser(
      targetMember.user,
      interaction.guild.name,
      campaign.id,
    );

    // 3. Track DM delivery status
    await this.repo.updateMemberDmDelivery(
      campaign.id,
      targetMember.id,
      dmResult.success ? 'delivered' : 'failed',
      dmResult.messageId,
      dmResult.channelId,
      dmResult.error,
    );

    if (dmResult.success) {
      const deadlineUnix = campaign.deadlineAt
        ? Math.floor(campaign.deadlineAt.getTime() / 1000)
        : 0;

      const successEmbed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('👑 FOUNDER VERIFICATION DM SENT')
        .setDescription(
          `Successfully sent verification DM to Founder <@${targetMember.id}> (${targetMember.user.tag}).\n\n` +
            `• **Exemption Status:** Protected (cannot be automatically removed at deadline)\n` +
            `• **Original Deadline:** <t:${deadlineUnix}:F> (<t:${deadlineUnix}:R>)\n` +
            `• **Decision Buttons:** \`I WANT TO STAY\` and \`I DON'T WANT TO STAY\`\n\n` +
            `*Their response will be recorded when they select an option in their private DM.*`,
        )
        .setFooter({ text: 'Chief Meow • Founder Verification Override' })
        .setTimestamp();

      await interaction.editReply({
        content: null,
        embeds: [successEmbed],
        components: [],
      });
    } else {
      await interaction.editReply({
        content: `⚠️ Could not deliver verification DM to Founder <@${targetMember.id}> (${dmResult.error ?? 'DMs closed'}). Recorded with failed DM status for staff review.`,
        embeds: [],
        components: [],
      });
    }
  }


  /**
   * Publishes member confirmation announcement to BOTH #general and 🔔・membership-update.
   * Ensures each channel receives the message at most once, and allows safe retries if either fails.
   */
  async publishMemberConfirmationToChannels(
    campaign: MembershipCampaign,
    targetUserId: string,
    client: Client,
  ): Promise<{ generalSuccess: boolean; updateSuccess: boolean }> {
    const confirmationContent =
      `🐾 **MEMBER CONFIRMED!**\n\n` +
      `Welcome, <@${targetUserId}>! You've secured your place in our private community. 👑`;

    let generalSuccess = false;
    let updateSuccess = false;

    const guild = await client.guilds.fetch(campaign.guildId).catch(() => null);
    if (!guild) {
      logger.error('[MEMBERSHIP_CAMPAIGN] Guild not found while publishing member confirmation', {
        guildId: campaign.guildId,
        targetUserId,
      });
      return { generalSuccess, updateSuccess };
    }

    // 1. Channel 1: #general (Atomic DB lock via tryLockMemberGeneralAnnouncement)
    try {
      const shouldAnnounceGeneral = await this.repo.tryLockMemberGeneralAnnouncement(
        campaign.id,
        targetUserId,
      );

      if (shouldAnnounceGeneral) {
        let generalChannel: TextChannel | null = null;
        if (campaign.generalChannelId) {
          generalChannel = (await guild.channels
            .fetch(campaign.generalChannelId)
            .catch(() => null)) as TextChannel | null;
        }
        if (!generalChannel) {
          generalChannel = this.findGeneralChannel(guild);
        }

        if (generalChannel) {
          await generalChannel.send({ content: confirmationContent });
          generalSuccess = true;
          logger.info('[MEMBERSHIP_CAMPAIGN] Published confirmation in general channel', {
            campaignId: campaign.id,
            channelId: generalChannel.id,
            targetUserId,
          });
        } else {
          logger.warn('[MEMBERSHIP_CAMPAIGN] General channel not found', {
            guildId: guild.id,
            targetUserId,
          });
          // Unlock so future retry can succeed when general channel is resolved
          await this.repo.unlockMemberGeneralAnnouncement(campaign.id, targetUserId);
        }
      } else {
        // Already announced previously in general
        generalSuccess = true;
      }
    } catch (err) {
      logger.error('[MEMBERSHIP_CAMPAIGN] Failed to send confirmation to general channel', {
        error: err instanceof Error ? err.message : String(err),
        targetUserId,
      });
      // Unlock on send failure so safe retry can re-attempt general
      await this.repo.unlockMemberGeneralAnnouncement(campaign.id, targetUserId).catch(() => {});
    }

    // 2. Channel 2: 🔔・membership-update (In-memory cache + recent channel message check)
    const updateCacheKey = `${campaign.id}:${targetUserId}`;
    let alreadyAnnouncedUpdate = this.announcedInUpdateCache.has(updateCacheKey);

    try {
      let updateChannel: TextChannel | null = null;
      if (campaign.announcementChannelId) {
        updateChannel = (await guild.channels
          .fetch(campaign.announcementChannelId)
          .catch(() => null)) as TextChannel | null;
      }
      if (!updateChannel) {
        const res = await this.ensureAnnouncementChannel(guild, client.user!);
        updateChannel = res.channel;
      }

      if (updateChannel) {
        if (!alreadyAnnouncedUpdate && typeof updateChannel.messages?.fetch === 'function') {
          // Check recent messages to survive process restarts
          try {
            const recent = await updateChannel.messages.fetch({ limit: 50 });
            alreadyAnnouncedUpdate = recent.some(
              (m) =>
                m.content.includes(`<@${targetUserId}>`) &&
                m.content.includes('MEMBER CONFIRMED!'),
            );
            if (alreadyAnnouncedUpdate) {
              this.announcedInUpdateCache.add(updateCacheKey);
            }
          } catch {
            // Ignore fetch error, proceed with send attempt if not in cache
          }
        }

        if (!alreadyAnnouncedUpdate) {
          await updateChannel.send({ content: confirmationContent });
          this.announcedInUpdateCache.add(updateCacheKey);
          updateSuccess = true;
          logger.info('[MEMBERSHIP_CAMPAIGN] Published confirmation in announcement channel', {
            campaignId: campaign.id,
            channelId: updateChannel.id,
            targetUserId,
          });
        } else {
          // Already announced previously in announcement channel
          updateSuccess = true;
        }
      }
    } catch (err) {
      logger.error('[MEMBERSHIP_CAMPAIGN] Failed to send confirmation to announcement channel', {
        error: err instanceof Error ? err.message : String(err),
        targetUserId,
      });
      // Do not add to cache on failure, allowing safe retry
    }

    return { generalSuccess, updateSuccess };
  }

  /**
   * Processes all pending due daily reminders.
   * Invoked on periodic worker ticks.
   */
  async processScheduledReminders(client: Client, now: Date = new Date()): Promise<number> {
    const dueReminders = await this.repo.getDuePendingReminders(now);
    let publishedCount = 0;

    for (const reminder of dueReminders) {
      try {
        const campaign = await this.repo.getCampaignById(reminder.campaignId);
        if (!campaign || campaign.status === 'cancelled' || campaign.status === 'completed') {
          await this.repo.markReminderFailed(reminder.id, 'Campaign cancelled or completed');
          continue;
        }

        const guild = await client.guilds.fetch(reminder.guildId).catch(() => null);
        if (!guild) {
          await this.repo.markReminderFailed(reminder.id, 'Guild not found');
          continue;
        }

        let channel: TextChannel | null = null;
        if (campaign.announcementChannelId) {
          channel = (await guild.channels
            .fetch(campaign.announcementChannelId)
            .catch(() => null)) as TextChannel | null;
        }
        if (!channel) {
          const res = await this.ensureAnnouncementChannel(guild, client.user!);
          channel = res.channel;
        }

        // Construct reminder message per dayIndex
        const daysLeft = 7 - reminder.dayIndex;
        let title = `⏳ MEMBERSHIP VERIFICATION — ${daysLeft} DAYS REMAINING`;
        let color = 0x5865f2;
        let desc =
          `This is a daily reminder to check your **direct messages from Chief Meow** to confirm your membership in ${guild.name}!\n\n` +
          `• **Time Remaining:** ${daysLeft} day(s) until the verification window closes.\n` +
          `• **How to Confirm:** All verification buttons are located in your private DM.\n` +
          `• Members who fail to respond before the deadline will be removed.`;

        if (reminder.dayIndex === 6) {
          title = '⚠️ MEMBERSHIP VERIFICATION — FINAL 24 HOURS!';
          color = 0xe67e22;
          desc =
            `**URGENT: Tomorrow is the deadline to confirm your membership!**\n\n` +
            `If you haven't responded to Chief Meow's private message yet, please open your DMs immediately and select your choice.\n\n` +
            `Unverified accounts will be removed at the deadline.`;
        } else if (reminder.dayIndex === 7) {
          title = '🚨 MEMBERSHIP VERIFICATION — DEADLINE ARRIVED';
          color = 0xed4245;
          desc =
            `The 7-day membership confirmation window has officially **closed**.\n\n` +
            `Accounts with successfully delivered DMs that did not confirm are now being processed for removal.\n\n` +
            `Thank you to all members who confirmed their place in our private community! 👑`;
        }

        const reminderEmbed = new EmbedBuilder()
          .setColor(color)
          .setTitle(title)
          .setDescription(desc)
          .setFooter({
            text: `Chief Meow Daily Reminder • Day ${reminder.dayIndex} of 7`,
          })
          .setTimestamp(now);

        const sentMsg = await channel.send({ embeds: [reminderEmbed] });
        await this.repo.markReminderPublished(reminder.id, sentMsg.id);
        publishedCount++;

        logger.info('[MEMBERSHIP_CAMPAIGN] Published daily reminder', {
          campaignId: campaign.id,
          dayIndex: reminder.dayIndex,
          messageId: sentMsg.id,
        });
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        await this.repo.markReminderFailed(reminder.id, errorMsg);
        logger.error('[MEMBERSHIP_CAMPAIGN] Failed to publish daily reminder', {
          reminderId: reminder.id,
          error: errorMsg,
        });
      }
    }

    return publishedCount;
  }

  /**
   * Processes the deadline for active campaigns whose deadline has elapsed.
   * Atomically transitions status, removes unconfirmed members who received DMs,
   * protects members with failed DMs by placing them in an admin review list,
   * and finalizes campaign metrics.
   */
  async processDeadlineRemovals(
    client: Client,
    campaignId: string,
  ): Promise<{
    removedCount: number;
    failedRemovalCount: number;
    reviewCount: number;
  }> {
    const campaign = await this.repo.getCampaignById(campaignId);
    if (!campaign) {
      throw new Error(`Campaign ${campaignId} not found.`);
    }

    // Transition to deadline_reached status
    await this.repo.updateCampaign(campaignId, { status: 'deadline_reached' });

    const guild = await client.guilds.fetch(campaign.guildId).catch(() => null);
    if (!guild) {
      throw new Error(`Guild ${campaign.guildId} not found.`);
    }

    // 1. Fetch unconfirmed members with successfully delivered DMs
    const membersToRemove = await this.repo.getMembersForDeadlineRemoval(campaignId);
    let removedCount = 0;
    let failedRemovalCount = 0;

    logger.info('[MEMBERSHIP_CAMPAIGN] Processing deadline removals', {
      campaignId,
      unconfirmedDeliveredCount: membersToRemove.length,
    });

    for (const mem of membersToRemove) {
      try {
        const guildMember = await guild.members.fetch(mem.userId).catch(() => null);
        if (guildMember) {
          // Double-check immunity / exemption
          const { isExempt } = this.isMemberExempt(guildMember, guild);
          if (isExempt) {
            await this.repo.recordRemovalResult(
              campaignId,
              mem.userId,
              'skipped',
              'Member is exempt from removal',
              'exempt',
            );
            continue;
          }

          await guildMember.kick('Membership verification campaign: non-response by deadline');
          await this.repo.recordRemovalResult(
            campaignId,
            mem.userId,
            'success',
            undefined,
            'removed_non_response',
          );
          removedCount++;
        } else {
          await this.repo.recordRemovalResult(
            campaignId,
            mem.userId,
            'skipped',
            'Member not found in guild',
            'removed_non_response',
          );
        }

        // Pacing delay (500ms) between kicks to respect Discord rate limits
        await new Promise((res) => setTimeout(res, 500));
      } catch (kickErr) {
        failedRemovalCount++;
        const errMsg = kickErr instanceof Error ? kickErr.message : String(kickErr);
        logger.error('[MEMBERSHIP_CAMPAIGN] Failed to kick unconfirmed member at deadline', {
          campaignId,
          userId: mem.userId,
          error: errMsg,
        });
        await this.repo.recordRemovalResult(
          campaignId,
          mem.userId,
          'failed',
          errMsg,
          'removed_non_response',
        );
      }
    }

    // 2. Members with failed DMs are strictly kept for Administrator Review (never kicked)
    const failedDmMembers = await this.repo.getMembersWithFailedDms(campaignId);

    // 3. Update final statistics and mark completed
    const stats = await this.repo.getCampaignStats(campaignId);
    await this.repo.updateCampaign(campaignId, {
      status: 'completed',
      completedAt: new Date(),
      totalConfirmed: stats.totalConfirmed,
      totalDeclined: stats.totalDeclined,
      totalRemovedNonResponse: stats.totalRemovedNonResponse,
      totalFailedDms: stats.totalFailedDms,
      totalFailedRemovals: stats.totalFailedRemovals,
    });

    // 4. Publish Final Campaign Results report
    try {
      let channel: TextChannel | null = null;
      if (campaign.announcementChannelId && guild?.channels?.fetch) {
        channel = (await guild.channels
          .fetch(campaign.announcementChannelId)
          .catch(() => null)) as TextChannel | null;
      }

      if (channel) {
        const reportEmbed = new EmbedBuilder()
          .setColor(0x2ecc71)
          .setTitle('📊 CHIEF MEOW — FINAL CAMPAIGN REPORT')
          .setDescription(
            `The 7-Day Membership Verification Campaign has completed.\n\n` +
              `### 📈 Results Summary:\n` +
              `• **Total Eligible Members:** ${stats.totalEligible}\n` +
              `• **Confirmed Members:** ${stats.totalConfirmed} ✅\n` +
              `• **Voluntary Departures:** ${stats.totalDeclined} 🚪\n` +
              `• **Removed for Non-Response:** ${stats.totalRemovedNonResponse} ❌\n` +
              `• **Failed DM Deliveries (Admin Review Required):** ${stats.totalFailedDms} ⚠️\n` +
              `• **Failed Removal Attempts:** ${stats.totalFailedRemovals} ⚠️\n` +
              `• **Exempt / Protected Members:** ${stats.totalExempt} 🛡️\n\n` +
              `*Members whose DMs failed were protected and NOT removed.*`,
          )
          .setFooter({ text: 'Chief Meow Campaign Complete • History Preserved' })
          .setTimestamp();

        await channel.send({ embeds: [reportEmbed] });
      }
    } catch (reportErr) {
      logger.error('[MEMBERSHIP_CAMPAIGN] Failed to publish final report to channel', reportErr);
    }

    return {
      removedCount,
      failedRemovalCount,
      reviewCount: failedDmMembers.length,
    };
  }

  /**
   * Generates a detailed report including review lists.
   */
  async getDetailedReport(campaignId: string): Promise<CampaignDetailedReport> {
    const campaign = await this.repo.getCampaignById(campaignId);
    if (!campaign) {
      throw new Error(`Campaign ${campaignId} not found.`);
    }

    const stats = await this.repo.getCampaignStats(campaignId);
    const failedDms = await this.repo.getMembersWithFailedDms(campaignId);
    const failedRemovals = await this.repo.getMembersWithFailedRemovals(campaignId);

    return {
      campaign,
      totalEligible: stats.totalEligible,
      totalConfirmed: stats.totalConfirmed,
      totalDeclined: stats.totalDeclined,
      totalRemovedNonResponse: stats.totalRemovedNonResponse,
      totalFailedDms: stats.totalFailedDms,
      totalFailedRemovals: stats.totalFailedRemovals,
      totalExempt: stats.totalExempt,
      failedDmMappings: failedDms.map((m) => ({
        userId: m.userId,
        userTag: m.userTag,
        error: m.dmDeliveryError,
      })),
      failedRemovalMappings: failedRemovals.map((m) => ({
        userId: m.userId,
        userTag: m.userTag,
        error: m.removalError,
      })),
    };
  }

  /**
   * Archives or deletes the announcement channel after campaign completion.
   */
  async archiveAnnouncementChannel(
    guild: Guild,
    action: 'archive' | 'delete',
  ): Promise<{ success: boolean; channelName: string }> {
    const channel = guild.channels.cache.find(
      (c) => c.name === CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME && c.type === ChannelType.GuildText,
    ) as TextChannel | undefined;

    if (!channel) {
      throw new Error(`Channel #${CAMPAIGN_ANNOUNCEMENT_CHANNEL_NAME} was not found.`);
    }

    const channelName = channel.name;

    if (action === 'delete') {
      await channel.delete(
        'Membership verification campaign completed and deleted by administrator.',
      );
      return { success: true, channelName };
    } else {
      // Archive mode: Rename and lock completely from view
      await channel.setName('membership-update-archived');
      await channel.permissionOverwrites.edit(guild.roles.everyone.id, {
        ViewChannel: false,
        SendMessages: false,
      });
      return { success: true, channelName: 'membership-update-archived' };
    }
  }
}
