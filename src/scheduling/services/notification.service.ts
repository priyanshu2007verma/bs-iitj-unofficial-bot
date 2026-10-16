import { Client, EmbedBuilder } from 'discord.js';
import { ReminderRepository } from '../repositories/reminder.repository.js';
import { GuildConfigRepository } from '../../database/repositories/guild-config.repository.js';
import { ReminderJobWithDetails } from '../types.js';
import { formatIstDateTime } from '../timezone.js';
import { logger } from '../../shared/logger.js';

export class NotificationService {
  constructor(
    private readonly client: Client,
    private readonly reminderRepo: ReminderRepository,
    private readonly guildConfigRepo: GuildConfigRepository,
  ) {}

  /**
   * Checks whether a Discord error is permanent (e.g. unknown channel, forbidden, unknown user)
   * or transient (e.g. rate limit, 500 server error, network timeout).
   */
  private isPermanentDiscordError(err: unknown): boolean {
    if (typeof err === 'object' && err !== null) {
      const code = (err as { code?: number | string }).code;
      if (
        code === 10003 ||
        code === '10003' ||
        code === 50001 ||
        code === '50001' ||
        code === 50013 ||
        code === '50013' ||
        code === 50007 ||
        code === '50007' ||
        code === 10007 ||
        code === '10007' ||
        code === 10013 ||
        code === '10013'
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Processes a single claimed reminder job:
   * 1. Posts rich announcement embed to the configured guild channel (if not already delivered).
   * 2. Delivers DMs to opted-in eligible members (with error handling and opt-out tracking).
   * 3. Finalizes or schedules retry for transient failures with exponential backoff.
   */
  async processJob(job: ReminderJobWithDetails): Promise<void> {
    logger.info('Processing reminder job', {
      jobId: job.id,
      guildId: job.guild_id,
      title: job.event_title,
    });

    let channelDeliveryStatus: 'delivered' | 'skipped' | 'failed' =
      job.channel_delivery_status === 'delivered' ? 'delivered' : 'skipped';
    let channelMessageId: string | null = job.channel_message_id;
    let errorMessage: string | null = null;
    let isChannelTransientFailure = false;

    // 1. Channel delivery: attempt only if not already delivered
    if (job.channel_delivery_status !== 'delivered') {
      try {
        const channelResult = await this.deliverToChannel(job);
        channelDeliveryStatus = channelResult.status;
        channelMessageId = channelResult.messageId;
        if (channelResult.status === 'failed') {
          if (channelResult.isTransient) {
            isChannelTransientFailure = true;
          }
          errorMessage = channelResult.error ?? 'Channel delivery failed';
        }
      } catch (chErr) {
        channelDeliveryStatus = 'failed';
        errorMessage = chErr instanceof Error ? chErr.message : String(chErr);
        isChannelTransientFailure = !this.isPermanentDiscordError(chErr);
      }
    }

    // 2. DM delivery to guild members: runs independently of channel outcome!
    try {
      await this.deliverMemberDms(job);
    } catch (dmErr) {
      logger.warn('Error during deliverMemberDms', {
        err: dmErr,
        jobId: job.id,
      });
    }

    // 3. Finalize or retry:
    // If channel delivery failed transiently and attempts < max_attempts, reschedule with exponential backoff
    if (isChannelTransientFailure && job.attempts < job.max_attempts) {
      const backoffSec = Math.min(300, Math.pow(2, job.attempts) * 30);
      logger.warn('Rescheduling job for retry due to transient channel failure', {
        jobId: job.id,
        attempts: job.attempts,
        backoffSec,
      });
      await this.reminderRepo.finalizeJob(job.id, {
        status: 'pending',
        channelDeliveryStatus,
        channelMessageId,
        errorMessage,
        retryBackoffSeconds: backoffSec,
      });
      return;
    }

    // Otherwise finalize as completed or failed
    const finalJobStatus =
      channelDeliveryStatus === 'failed' && job.attempts >= job.max_attempts
        ? 'failed'
        : 'completed';
    await this.reminderRepo.finalizeJob(job.id, {
      status: finalJobStatus,
      channelDeliveryStatus,
      channelMessageId,
      errorMessage,
    });

    logger.info('Successfully finalized reminder job', { jobId: job.id, status: finalJobStatus });
  }

  /**
   * Delivers an announcement embed to the appropriate guild channel based on event_type.
   */
  private async deliverToChannel(job: ReminderJobWithDetails): Promise<{
    status: 'delivered' | 'skipped' | 'failed';
    messageId: string | null;
    isTransient?: boolean;
    error?: string;
  }> {
    const config = await this.guildConfigRepo.getGuildConfig(job.guild_id);
    if (!config) {
      logger.warn(
        `Guild configuration missing for guild ${job.guild_id}. Channel announcements cannot be dispatched until a guild_config row is initialized.`,
        { guildId: job.guild_id, jobId: job.id },
      );
      return { status: 'skipped', messageId: null, error: 'Guild configuration not found' };
    }

    // Determine target channel
    let targetChannelId: string | null = null;
    const isExamOrDeadline =
      job.event_type === 'exam' ||
      job.event_type === 'quiz' ||
      job.event_type === 'assignment_deadline';

    if (isExamOrDeadline) {
      targetChannelId = config.testsChannelId || config.announcementsChannelId;
    } else {
      targetChannelId = config.classesChannelId || config.announcementsChannelId;
    }

    if (!targetChannelId) {
      logger.warn(
        `No notification channel configured for ${isExamOrDeadline ? 'tests/deadlines' : 'classes'} in guild ${job.guild_id}. Please configure classes_channel_id, tests_channel_id, or announcements_channel_id in guild_config.`,
        {
          guildId: job.guild_id,
          jobId: job.id,
          eventType: job.event_type,
        },
      );
      return {
        status: 'skipped',
        messageId: null,
        error: 'No target notification channel configured',
      };
    }

    try {
      const channel = await this.client.channels.fetch(targetChannelId);
      if (
        !channel ||
        typeof channel.isTextBased !== 'function' ||
        !channel.isTextBased() ||
        typeof (channel as { isSendable?: () => boolean }).isSendable !== 'function' ||
        !(channel as { isSendable: () => boolean }).isSendable() ||
        typeof (channel as { send?: unknown }).send !== 'function'
      ) {
        logger.warn(
          'Target notification channel was not found or is not a sendable text-based channel',
          { targetChannelId },
        );
        return {
          status: 'failed',
          messageId: null,
          isTransient: false,
          error: 'Target channel was not found or is not a sendable text-based channel',
        };
      }

      const embed = this.buildNotificationEmbed(job, false);
      const roleId = job.target_role_id?.trim();
      const isValidRoleId = Boolean(
        roleId && /^\d{17,20}$/.test(roleId) && roleId !== job.guild_id,
      );
      const sendPayload: {
        content?: string;
        embeds: EmbedBuilder[];
        allowedMentions: { roles: string[]; parse: [] };
      } = {
        embeds: [embed],
        allowedMentions:
          isValidRoleId && roleId ? { roles: [roleId], parse: [] } : { roles: [], parse: [] },
      };

      if (isValidRoleId && roleId) {
        sendPayload.content = `<@&${roleId}>`;
      }

      const message = await (
        channel as { send: (opts: typeof sendPayload) => Promise<{ id: string }> }
      ).send(sendPayload);
      return { status: 'delivered', messageId: message.id };
    } catch (err) {
      const isPermanent = this.isPermanentDiscordError(err);
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error('Failed to send message to Discord notification channel', {
        err,
        targetChannelId,
        isPermanent,
      });
      return {
        status: 'failed',
        messageId: null,
        isTransient: !isPermanent,
        error: errorMsg,
      };
    }
  }

  /**
   * Delivers DMs to guild members who have not opted out.
   * Enumeration is bounded to protect memory and avoid excessive Discord Gateway load.
   */
  private async deliverMemberDms(job: ReminderJobWithDetails): Promise<void> {
    try {
      const guild = await this.client.guilds.fetch(job.guild_id);
      if (!guild) return;

      // Fetch non-bot guild members safely (bounded)
      let members;
      try {
        members = await guild.members.fetch({ limit: 100 });
      } catch (fetchErr) {
        logger.warn('Could not fetch guild members for DM delivery (check GuildMembers intent)', {
          err: fetchErr,
          guildId: job.guild_id,
        });
        return;
      }

      const memberList =
        typeof members.values === 'function'
          ? Array.from(members.values())
          : Array.isArray(members)
            ? members
            : [];

      const targetRoleId = job.target_role_id?.trim();
      const isValidTargetRole = Boolean(
        targetRoleId && /^\d{17,20}$/.test(targetRoleId) && targetRoleId !== job.guild_id,
      );

      // Approved fail-closed policy for academic reminder DMs:
      // If target_role_id is NULL or not a valid role ID, suppress DM delivery to prevent guild-wide broadcast.
      if (
        job.target_role_id === null ||
        (job.target_role_id !== undefined && (!isValidTargetRole || !targetRoleId))
      ) {
        logger.info(
          'Skipping DM delivery for reminder job with unmapped target_role_id (fail-closed policy)',
          {
            jobId: job.id,
            guildId: job.guild_id,
            title: job.event_title,
          },
        );
        return;
      }

      const nonBots = memberList.filter((m) => {
        if (m.user?.bot) return false;
        // Role-based recipient filtering: only members holding target role receive DMs
        if (targetRoleId && (!m.roles?.cache || !m.roles.cache.has(targetRoleId))) {
          return false;
        }
        return true;
      });

      // Fetch previously delivered member IDs for this job to avoid duplicates during retries/recovery
      const deliveredMemberIds = await this.reminderRepo.getDeliveredMemberIdsForJob(job.id);

      for (const member of nonBots) {
        // Skip members who have already successfully received this reminder DM
        if (deliveredMemberIds.has(member.id)) {
          logger.debug('Skipping member who already received this reminder DM', {
            jobId: job.id,
            userId: member.id,
          });
          continue;
        }

        try {
          const dmsEnabled = await this.reminderRepo.getMemberPreference(job.guild_id, member.id);
          if (!dmsEnabled) {
            await this.reminderRepo.recordMemberDmDelivery({
              job_id: job.id,
              guild_id: job.guild_id,
              user_id: member.id,
              status: 'opted_out',
            });
            continue;
          }

          const embed = this.buildNotificationEmbed(job, true);
          await member.send({ embeds: [embed] });

          // DM was successfully accepted by Discord Gateway. Record delivery persistence.
          try {
            await this.reminderRepo.recordMemberDmDelivery({
              job_id: job.id,
              guild_id: job.guild_id,
              user_id: member.id,
              status: 'delivered',
            });
          } catch (trackingErr) {
            // Persistence failed AFTER successful DM dispatch.
            // Log as an isolated tracking error; never resend the DM to prevent duplicates.
            logger.error(
              'DM delivered successfully to recipient, but recording delivery status in database failed',
              {
                jobId: job.id,
                err: trackingErr,
              },
            );
          }
        } catch (dmErr: unknown) {
          // If member has DMs closed or blocked bot (DiscordAPIError 50007: Cannot send messages to this user)
          const isPerm = this.isPermanentDiscordError(dmErr);
          logger.debug('Could not deliver DM to user', { err: dmErr, isPerm });
          try {
            await this.reminderRepo.recordMemberDmDelivery({
              job_id: job.id,
              guild_id: job.guild_id,
              user_id: member.id,
              status: 'failed',
              error_message: dmErr instanceof Error ? dmErr.message : String(dmErr),
            });
          } catch (recordErr) {
            logger.warn('Failed to record failed DM delivery attempt', {
              jobId: job.id,
              err: recordErr,
            });
          }
        }
      }
    } catch (err) {
      logger.warn('Error during member DM broadcast iteration', { err, guildId: job.guild_id });
    }
  }

  /**
   * Constructs a formatted Discord Embed for reminders with event-specific semantic templates.
   */
  buildNotificationEmbed(job: ReminderJobWithDetails, isDm: boolean): EmbedBuilder {
    const leadTimeStr =
      job.lead_time_minutes >= 60
        ? `${Math.round(job.lead_time_minutes / 60)} hour(s)`
        : `${job.lead_time_minutes} minute(s)`;

    const formattedTime = formatIstDateTime(job.occurrence_start_time);
    const subjectBadge = job.subject_code ? `[${job.subject_code}] ` : '';
    const subjectName = job.subject_name
      ? job.subject_name
      : job.subject_code
        ? job.subject_code
        : 'scheduled';

    const titleLower = job.event_title.toLowerCase();
    const isClosingMarker =
      titleLower.includes('closes') ||
      titleLower.includes('is due') ||
      titleLower.includes('deadline');
    const isOpeningMarker =
      titleLower.includes(' opens') ||
      titleLower.endsWith(' opens') ||
      titleLower.includes('is now open');

    let title: string;
    let description: string;
    let color: number;
    let timeFieldName = '📅 Date & Time';

    if (job.occurrence_status === 'cancelled') {
      title = `❌ Cancelled: ${subjectBadge}${job.event_title}`;
      description = `This session has been cancelled.`;
      color = 0xed4245;
      timeFieldName = '📅 Original Date & Time';
    } else if (job.occurrence_status === 'rescheduled') {
      title = `⚠️ Rescheduled: ${subjectBadge}${job.event_title}`;
      description = `This session has been rescheduled. Updated schedule: **${formattedTime}** (in approximately **${leadTimeStr}**).`;
      color = 0xfee75c;
      timeFieldName = '📅 Updated Date & Time';
    } else if (isOpeningMarker) {
      title = `📢 Now Open: ${subjectBadge}${job.event_title}`;
      const assetWord = job.event_type === 'quiz' ? 'quiz' : 'assignment';
      description = `Your ${assetWord} is now open.`;
      color = 0x57f287;
      timeFieldName = '🟢 Opens At';
    } else if (
      job.event_type === 'assignment_deadline' ||
      (job.event_type === 'quiz' && isClosingMarker)
    ) {
      title = `⏰ Deadline Reminder: ${subjectBadge}${job.event_title}`;
      const assetWord = job.event_type === 'quiz' ? 'quiz' : 'assignment';
      description = `Your ${assetWord} closes on **${formattedTime}** (in approximately **${leadTimeStr}**). Submit before the deadline.`;
      color = 0xff4d4f;
      timeFieldName = '⏰ Closes At / Deadline';
    } else if (job.event_type === 'lecture' || job.event_type === 'practical') {
      title = `🔔 Reminder: ${subjectBadge}${job.event_title}`;
      const sessionLabel = job.event_type === 'practical' ? 'practical session' : 'class';
      description = `Your ${subjectName} ${sessionLabel} is scheduled for **${formattedTime}** (begins in approximately **${leadTimeStr}**).`;
      color = 0x1890ff;
    } else if (job.event_type === 'tutorial') {
      title = `🔔 Reminder: ${subjectBadge}${job.event_title}`;
      description = `Your ${subjectName} tutorial session begins in approximately **${leadTimeStr}** (${formattedTime}).`;
      color = 0x1890ff;
    } else if (job.event_type === 'exam') {
      title = `🔔 Reminder: ${subjectBadge}${job.event_title}`;
      description = `Your ${subjectName} exam is scheduled for **${formattedTime}** (begins in approximately **${leadTimeStr}**).`;
      color = 0xff4d4f;
    } else if (job.event_type === 'quiz') {
      title = `🔔 Reminder: ${subjectBadge}${job.event_title}`;
      description = `Your ${subjectName} quiz session begins in approximately **${leadTimeStr}** (${formattedTime}).`;
      color = 0xff4d4f;
    } else {
      // Neutral fallback for project_presentation, other, or unclassified
      title = `🔔 Reminder: ${subjectBadge}${job.event_title}`;
      description = `Your ${subjectName} session is scheduled for **${formattedTime}** (begins in approximately **${leadTimeStr}**).`;
      color = 0x1890ff;
    }

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(color)
      .setDescription(description)
      .addFields(
        {
          name: timeFieldName,
          value: formattedTime,
          inline: false,
        },
        {
          name: '🏷️ Event Type',
          value: job.event_type.replace('_', ' ').toUpperCase(),
          inline: true,
        },
      );

    if (job.subject_name) {
      embed.addFields({
        name: '📚 Subject',
        value: `${job.subject_name} (${job.subject_code ?? 'N/A'})`,
        inline: true,
      });
    }

    if (job.occurrence_location) {
      embed.addFields({ name: '📍 Location', value: job.occurrence_location, inline: true });
    }

    if (job.occurrence_meet_url) {
      embed.addFields({
        name: '🔗 Meeting Link',
        value: `[Join Online Meeting](${job.occurrence_meet_url})`,
        inline: false,
      });
    }

    embed.setFooter({
      text: isDm
        ? 'Manage DM alerts anytime using /reminders'
        : 'BS IITJ Academic Hub • All times in Asia/Kolkata (IST)',
    });
    embed.setTimestamp(job.occurrence_start_time);

    return embed;
  }
}
