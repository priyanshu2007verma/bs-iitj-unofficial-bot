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
   * Processes a single claimed reminder job:
   * 1. Posts rich announcement embed to the configured guild channel.
   * 2. Delivers DMs to opted-in eligible members (with error handling and opt-out tracking).
   * 3. Finalizes the job in PostgreSQL.
   */
  async processJob(job: ReminderJobWithDetails): Promise<void> {
    logger.info('Processing reminder job', {
      jobId: job.id,
      guildId: job.guild_id,
      title: job.event_title,
    });

    let channelDeliveryStatus: 'delivered' | 'skipped' | 'failed' = 'skipped';
    let channelMessageId: string | null = null;
    let errorMessage: string | null = null;

    try {
      // 1. Channel delivery
      const channelResult = await this.deliverToChannel(job);
      channelDeliveryStatus = channelResult.status;
      channelMessageId = channelResult.messageId;

      // 2. DM delivery to guild members
      await this.deliverMemberDms(job);

      await this.reminderRepo.finalizeJob(job.id, {
        status: 'completed',
        channelDeliveryStatus,
        channelMessageId,
        errorMessage: null,
      });

      logger.info('Successfully completed reminder job', { jobId: job.id });
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
      logger.error('Failed to complete reminder job', { err, jobId: job.id });

      await this.reminderRepo.finalizeJob(job.id, {
        status: 'failed',
        channelDeliveryStatus,
        channelMessageId,
        errorMessage,
      });
    }
  }

  /**
   * Delivers an announcement embed to the appropriate guild channel based on event_type.
   */
  private async deliverToChannel(
    job: ReminderJobWithDetails,
  ): Promise<{ status: 'delivered' | 'skipped' | 'failed'; messageId: string | null }> {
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
        return { status: 'failed', messageId: null };
      }

      const embed = this.buildNotificationEmbed(job, false);
      const message = await channel.send({ embeds: [embed] });
      return { status: 'delivered', messageId: message.id };
    } catch (err) {
      logger.error('Failed to send message to Discord notification channel', {
        err,
        targetChannelId,
      });
      return { status: 'failed', messageId: null };
    }
  }

  /**
   * Delivers DMs to guild members who have not opted out.
   */
  private async deliverMemberDms(job: ReminderJobWithDetails): Promise<void> {
    try {
      const guild = await this.client.guilds.fetch(job.guild_id);
      if (!guild) return;

      // Fetch non-bot guild members
      const members = await guild.members.fetch();
      const nonBots = members.filter((m) => !m.user.bot);

      for (const [, member] of nonBots) {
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
          logger.debug('Could not deliver DM to user', { err: dmErr, userId: member.id });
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
