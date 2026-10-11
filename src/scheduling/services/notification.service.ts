import { Client, EmbedBuilder, TextChannel } from 'discord.js';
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
        if (channelResult.status === 'failed' && channelResult.isTransient) {
          isChannelTransientFailure = true;
          errorMessage = channelResult.error ?? 'Channel delivery failed (transient)';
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
      logger.warn('No guild config found, skipping channel delivery', { guildId: job.guild_id });
      return { status: 'skipped', messageId: null };
    }

    // Determine target channel
    let targetChannelId: string | null = null;
    if (
      job.event_type === 'exam' ||
      job.event_type === 'quiz' ||
      job.event_type === 'assignment_deadline'
    ) {
      targetChannelId = config.testsChannelId || config.announcementsChannelId;
    } else {
      targetChannelId = config.classesChannelId || config.announcementsChannelId;
    }

    if (!targetChannelId) {
      logger.info('No configured notification channel found', { guildId: job.guild_id });
      return { status: 'skipped', messageId: null };
    }

    try {
      const channel = await this.client.channels.fetch(targetChannelId);
      if (!channel || !(channel instanceof TextChannel)) {
        logger.warn('Target notification channel is not a valid TextChannel', { targetChannelId });
        return {
          status: 'failed',
          messageId: null,
          isTransient: false,
          error: 'Target channel is not a TextChannel',
        };
      }

      const embed = this.buildNotificationEmbed(job, false);
      const message = await channel.send({ embeds: [embed] });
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
      const nonBots = memberList.filter((m) => !m.user?.bot);

      for (const member of nonBots) {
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

          await this.reminderRepo.recordMemberDmDelivery({
            job_id: job.id,
            guild_id: job.guild_id,
            user_id: member.id,
            status: 'delivered',
          });
        } catch (dmErr: unknown) {
          // If member has DMs closed or blocked bot (DiscordAPIError 50007: Cannot send messages to this user)
          const isPerm = this.isPermanentDiscordError(dmErr);
          logger.debug('Could not deliver DM to user', { err: dmErr, userId: member.id, isPerm });
          await this.reminderRepo.recordMemberDmDelivery({
            job_id: job.id,
            guild_id: job.guild_id,
            user_id: member.id,
            status: 'failed',
            error_message: dmErr instanceof Error ? dmErr.message : String(dmErr),
          });
        }
      }
    } catch (err) {
      logger.warn('Error during member DM broadcast iteration', { err, guildId: job.guild_id });
    }
  }

  /**
   * Constructs a formatted Discord Embed for reminders.
   */
  buildNotificationEmbed(job: ReminderJobWithDetails, isDm: boolean): EmbedBuilder {
    const isExamOrQuiz =
      job.event_type === 'exam' ||
      job.event_type === 'quiz' ||
      job.event_type === 'assignment_deadline';
    const color = isExamOrQuiz ? 0xff4d4f : 0x1890ff; // Red for tests/deadlines, Blue for classes

    const leadTimeStr =
      job.lead_time_minutes >= 60
        ? `${Math.round(job.lead_time_minutes / 60)} hour(s)`
        : `${job.lead_time_minutes} minute(s)`;

    const subjectBadge = job.subject_code ? `[${job.subject_code}] ` : '';
    const title = `🔔 Reminder: ${subjectBadge}${job.event_title}`;

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(color)
      .setDescription(
        `This event is scheduled to start in approximately **${leadTimeStr}**.\n` +
          (isDm ? '_You are receiving this DM based on your notification settings._\n' : ''),
      )
      .addFields(
        {
          name: '📅 Date & Time',
          value: formatIstDateTime(job.occurrence_start_time),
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
        value: `${job.subject_name} (${job.subject_code})`,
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
