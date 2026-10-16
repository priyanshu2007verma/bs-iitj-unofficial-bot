import { Client, EmbedBuilder, TextBasedChannel } from 'discord.js';
import type { Pool } from 'pg';
import { logger } from '../../shared/logger.js';
import { AnnouncementRepository } from '../repositories/announcement.repository.js';
import { ReminderRepository } from '../../scheduling/repositories/reminder.repository.js';
import type {
  Announcement,
  AnnouncementChannelStatus,
  AnnouncementDelivery,
  AnnouncementDeliveryStatus,
} from '../types.js';

export interface AnnouncementDispatcherOptions {
  batchSize?: number;
  concurrency?: number;
  maxRetries?: number;
}

export class AnnouncementService {
  private isDispatching = false;
  private activeAnnouncementIds = new Set<string>();

  constructor(
    private readonly client: Client,
    readonly pool: Pool,
    private readonly announcementRepo: AnnouncementRepository,
    private readonly reminderRepo: ReminderRepository,
  ) {}

  /**
   * Distinguishes permanent Discord errors (e.g. DMs closed, bot blocked, unknown user/channel)
   * from retryable transient errors (e.g. rate limits, 5xx outages, network timeouts).
   */
  isPermanentDiscordError(err: unknown): boolean {
    if (typeof err === 'object' && err !== null) {
      const code = (err as { code?: number | string }).code;
      if (
        code === 10003 ||
        code === '10003' || // Unknown Channel
        code === 50001 ||
        code === '50001' || // Missing Access
        code === 50013 ||
        code === '50013' || // Missing Permissions
        code === 50007 ||
        code === '50007' || // Cannot send messages to this user
        code === 10007 ||
        code === '10007' || // Unknown Member
        code === 10013 ||
        code === '10013' // Unknown User
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Extracts rate limit delay (in ms) from Discord error if present.
   */
  extractRateLimitDelayMs(err: unknown): number | null {
    if (typeof err === 'object' && err !== null) {
      // @discordjs/rest RateLimitError has timeToReset or retryAfter
      const candidate = err as { timeToReset?: number; retryAfter?: number };
      if (typeof candidate.timeToReset === 'number' && candidate.timeToReset > 0) {
        return candidate.timeToReset;
      }
      if (typeof candidate.retryAfter === 'number' && candidate.retryAfter > 0) {
        return candidate.retryAfter;
      }
    }
    return null;
  }

  /**
   * Builds the formatted announcement embed for channel or DM delivery.
   */
  buildAnnouncementEmbed(announcement: Announcement, isDm: boolean = false): EmbedBuilder {
    const embed = new EmbedBuilder()
      .setTitle(announcement.title)
      .setDescription(announcement.content)
      .setColor(0x5865f2) // Blurple
      .setTimestamp(announcement.createdAt);

    if (isDm) {
      embed.setFooter({
        text: 'BS IITJ Official Notification • You received this DM based on your notification preferences',
      });
    } else {
      embed.setFooter({
        text: 'BS IITJ Official Announcement',
      });
    }

    return embed;
  }

  /**
   * Resolves eligible guild members using supported pagination,
   * checks DM preferences, and persists the full snapshot.
   */
  async resolveAndPersistRecipientSnapshot(
    announcementId: string,
    guildId: string,
    targetRoleId?: string | null,
  ): Promise<number> {
    const guild = await this.client.guilds.fetch(guildId).catch((err) => {
      logger.warn('Failed to fetch guild for recipient resolution', { guildId, err });
      return null;
    });

    if (!guild) {
      logger.error('Guild not found for announcement recipient resolution', { guildId });
      return 0;
    }

    const recipientEntries: Array<{ userId: string; status: AnnouncementDeliveryStatus }> = [];

    try {
      let lastId: string | undefined = undefined;
      let hasMore = true;

      // Paged member fetching using Discord.js supported pagination (limit: 1000)
      while (hasMore) {
        const fetchOptions: { limit: number; after?: string } = { limit: 1000 };
        if (lastId) {
          fetchOptions.after = lastId;
        }

        const members = await guild.members.fetch(fetchOptions);
        if (members.size === 0) {
          hasMore = false;
          break;
        }

        // 1. Filter bot accounts and optional target role
        const eligibleMembers = [];
        for (const [, member] of members) {
          lastId = member.id;

          if (member.user.bot) {
            continue;
          }

          if (targetRoleId && !member.roles.cache.has(targetRoleId)) {
            continue;
          }

          eligibleMembers.push(member);
        }

        // 2. Fetch preferences in a single batch query for this page
        const memberIds = eligibleMembers.map((m) => m.id);
        const preferencesMap = await this.reminderRepo.getMemberPreferencesBatch(
          guildId,
          memberIds,
        );

        // 3. Populate recipient entries
        for (const member of eligibleMembers) {
          const dmsEnabled = preferencesMap.get(member.id) ?? true;
          recipientEntries.push({
            userId: member.id,
            status: dmsEnabled ? 'pending' : 'opted_out',
          });
        }

        if (members.size < 1000) {
          hasMore = false;
        }
      }
    } catch (err) {
      logger.error('Error fetching guild members during snapshot creation', {
        guildId,
        announcementId,
        err,
      });
      throw err;
    }

    // Persist full snapshot atomically in chunks
    const inserted = await this.announcementRepo.persistRecipientSnapshot(
      announcementId,
      guildId,
      recipientEntries,
    );

    return inserted;
  }

  /**
   * Publishes announcement to the configured target Discord channel.
   * Cautious recovery: does not repost if already delivered.
   */
  /**
   * Publishes announcement to the configured target Discord channel.
   * Cautious recovery: does not repost if already delivered.
   * Fenced by ownerToken when provided.
   *
   * NOTE (Concurrency & At-Least-Once Delivery):
   * Exactly-once delivery across external HTTP/REST networks (Discord API) is theoretically
   * impossible due to the dual-generals problem. Between `verifyOwnership()` in PostgreSQL
   * and `channel.send()`, an abrupt crash or extreme network pause could allow lease expiry
   * and reclamation by another worker. The system minimizes dual-delivery windows and prevents
   * stale workers from overwriting database records, guaranteeing at-least-once delivery.
   */
  async deliverToChannel(
    announcement: Announcement,
    ownerToken?: string,
  ): Promise<{ status: AnnouncementChannelStatus; messageId?: string | null; error?: string }> {
    // If channel publication was already confirmed delivered or skipped, do not repost
    if (announcement.channelStatus === 'delivered' || announcement.channelStatus === 'skipped') {
      return { status: announcement.channelStatus, messageId: announcement.channelMessageId };
    }

    // Verify ownership fence prior to Discord REST dispatch
    if (ownerToken) {
      const stillOwned = await this.announcementRepo.verifyOwnership(announcement.id, ownerToken);
      if (!stillOwned) {
        logger.warn('Lost announcement ownership fence prior to channel delivery, aborting', {
          announcementId: announcement.id,
          ownerToken,
        });
        return { status: 'failed', error: 'Lease ownership lost prior to channel delivery' };
      }
    }

    try {
      const channel = await this.client.channels.fetch(announcement.targetChannelId);
      if (
        !channel ||
        !channel.isTextBased() ||
        typeof (channel as { isSendable?: () => boolean }).isSendable !== 'function' ||
        !(channel as { isSendable: () => boolean }).isSendable() ||
        typeof (channel as { send?: unknown }).send !== 'function'
      ) {
        const errorMsg = 'Target channel was not found or is not a sendable text-based channel';
        await this.announcementRepo.updateChannelPublication(announcement.id, {
          channelStatus: 'failed',
          channelError: errorMsg,
          ownerToken,
        });
        return { status: 'failed', error: errorMsg };
      }

      const embed = this.buildAnnouncementEmbed(announcement, false);
      const targetRoleId = announcement.targetRoleId?.trim();
      const isValidTargetRole = Boolean(
        targetRoleId &&
          /^\d{17,20}$/.test(targetRoleId) &&
          targetRoleId !== announcement.guildId,
      );

      const sendPayload: {
        content?: string;
        embeds: EmbedBuilder[];
        allowedMentions: { roles: string[]; parse: [] };
      } = {
        embeds: [embed],
        allowedMentions:
          isValidTargetRole && targetRoleId
            ? { roles: [targetRoleId], parse: [] }
            : { roles: [], parse: [] },
      };

      if (isValidTargetRole && targetRoleId) {
        sendPayload.content = `<@&${targetRoleId}>`;
      }

      const message = await (
        channel as TextBasedChannel & { send: (opts: unknown) => Promise<{ id: string }> }
      ).send(sendPayload);

      // Update channel status with message ID and ownerToken fence
      await this.announcementRepo.updateChannelPublication(announcement.id, {
        channelStatus: 'delivered',
        channelMessageId: message.id,
        ownerToken,
      });

      return { status: 'delivered', messageId: message.id };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error('Failed to post announcement to Discord channel', {
        announcementId: announcement.id,
        channelId: announcement.targetChannelId,
        err,
      });

      await this.announcementRepo.updateChannelPublication(announcement.id, {
        channelStatus: 'failed',
        channelError: errorMsg,
        ownerToken,
      });

      return { status: 'failed', error: errorMsg };
    }
  }

  /**
   * Dispatches direct messages for pending recipients with bounded concurrency,
   * Discord rate limit awareness, and fenced heartbeat renewal.
   */
  async dispatchRecipientDms(
    announcement: Announcement,
    ownerToken?: string,
    options?: { concurrency?: number; batchSize?: number },
  ): Promise<void> {
    if (!announcement.dmBroadcast) {
      // DMs not requested, immediately sync counters
      await this.announcementRepo.syncCounters(announcement.id, ownerToken);
      return;
    }

    const concurrency = options?.concurrency ?? 5;
    const batchSize = options?.batchSize ?? 50;

    let hasMorePending = true;

    while (hasMorePending) {
      // Prior to querying or processing next batch, verify active ownership
      if (ownerToken) {
        const stillOwned = await this.announcementRepo.verifyOwnership(announcement.id, ownerToken);
        if (!stillOwned) {
          logger.warn(
            'Lost announcement ownership fence prior to fetching batch, aborting DM dispatch',
            {
              announcementId: announcement.id,
              ownerToken,
            },
          );
          return;
        }
      }

      const pendingDeliveries = await this.announcementRepo.getPendingDeliveries(
        announcement.id,
        batchSize,
      );

      if (pendingDeliveries.length === 0) {
        hasMorePending = false;
        break;
      }

      // Process batch with bounded worker pool
      for (let i = 0; i < pendingDeliveries.length; i += concurrency) {
        // Verify lease before dispatching each sub-batch
        if (ownerToken) {
          const stillOwned = await this.announcementRepo.verifyOwnership(
            announcement.id,
            ownerToken,
          );
          if (!stillOwned) {
            logger.warn(
              'Lost announcement ownership fence during sub-batch DM dispatch, aborting',
              {
                announcementId: announcement.id,
                ownerToken,
              },
            );
            return;
          }
        }

        const slice = pendingDeliveries.slice(i, i + concurrency);
        await Promise.all(
          slice.map((delivery) => this.sendDmToRecipient(announcement, delivery, ownerToken)),
        );
      }

      // Sync counters and renew heartbeat lease after every batch
      const syncSuccess = await this.announcementRepo.syncCounters(announcement.id, ownerToken);
      if (ownerToken) {
        const heartbeatExtended = await this.announcementRepo.touchAnnouncementHeartbeat(
          announcement.id,
          ownerToken,
        );
        if (!heartbeatExtended || !syncSuccess) {
          logger.warn(
            'Failed to renew heartbeat or sync counters; lease lost to another worker, halting dispatch',
            {
              announcementId: announcement.id,
              ownerToken,
            },
          );
          return;
        }
      }

      if (pendingDeliveries.length < batchSize) {
        hasMorePending = false;
      }
    }

    // Final counter & invariant sync
    await this.announcementRepo.syncCounters(announcement.id, ownerToken);
  }

  /**
   * Sends a single DM to a recipient, recording outcomes and respecting rate limits.
   *
   * NOTE (Concurrency & At-Least-Once Delivery):
   * An atomic verification happens before each sub-batch in dispatchRecipientDms.
   * If a worker is frozen for > lease duration while calling Discord REST user.send(),
   * another worker may have reclaimed the announcement. The fenced DB update in
   * `recordRecipientDelivery` will safely reject modifications from the stale worker,
   * though the DM was sent.
   */
  private async sendDmToRecipient(
    announcement: Announcement,
    delivery: AnnouncementDelivery,
    ownerToken?: string,
  ): Promise<void> {
    try {
      const user = await this.client.users.fetch(delivery.userId);
      if (!user || user.bot) {
        await this.announcementRepo.recordRecipientDelivery(announcement.id, delivery.userId, {
          status: 'skipped',
          errorMessage: 'User not found or is a bot',
          ownerToken,
        });
        return;
      }

      const embed = this.buildAnnouncementEmbed(announcement, true);
      await user.send({ embeds: [embed] });

      // Delivery succeeded
      await this.announcementRepo.recordRecipientDelivery(announcement.id, delivery.userId, {
        status: 'delivered',
        ownerToken,
      });
    } catch (err: unknown) {
      const isPermanent = this.isPermanentDiscordError(err);
      const rateLimitDelay = this.extractRateLimitDelayMs(err);

      if (rateLimitDelay) {
        logger.warn('Hit Discord rate limit during DM dispatch, pausing worker', {
          announcementId: announcement.id,
          userId: delivery.userId,
          delayMs: rateLimitDelay,
        });

        // Extend lease to cover rate limit pause window if fenced
        if (ownerToken) {
          const additionalExtensionSeconds = Math.ceil(rateLimitDelay / 1000) + 60;
          await this.announcementRepo.touchAnnouncementHeartbeat(
            announcement.id,
            ownerToken,
            additionalExtensionSeconds,
          );
        }

        await new Promise((res) => setTimeout(res, rateLimitDelay));
      }

      const errorCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: unknown }).code)
          : null;
      const errorMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message: unknown }).message)
            : String(err);

      // Record recipient failure
      await this.announcementRepo.recordRecipientDelivery(announcement.id, delivery.userId, {
        status: 'failed',
        errorCode,
        errorMessage,
        ownerToken,
      });

      logger.debug('DM delivery failed for recipient', {
        announcementId: announcement.id,
        userId: delivery.userId,
        isPermanent,
        errorCode,
        errorMessage,
      });
    }
  }

  /**
   * Dispatches a single announcement end-to-end:
   * 1. Delivers channel announcement (if not already done).
   * 2. Delivers DMs to eligible members (if enabled).
   * 3. Syncs counters and evaluates completion invariant.
   */
  async processAnnouncement(announcement: Announcement, ownerToken?: string): Promise<void> {
    if (this.activeAnnouncementIds.has(announcement.id)) {
      logger.warn('Announcement is already being processed locally, skipping concurrent call', {
        id: announcement.id,
      });
      return;
    }

    this.activeAnnouncementIds.add(announcement.id);
    try {
      // 1. Channel delivery
      const channelResult = await this.deliverToChannel(announcement, ownerToken);
      announcement.channelStatus = channelResult.status;
      announcement.channelMessageId = channelResult.messageId ?? announcement.channelMessageId;

      // 2. DM broadcast
      if (announcement.dmBroadcast) {
        await this.dispatchRecipientDms(announcement, ownerToken);
      } else {
        await this.announcementRepo.syncCounters(announcement.id, ownerToken);
      }
    } finally {
      this.activeAnnouncementIds.delete(announcement.id);
    }
  }

  /**
   * Polling tick handler:
   * 1. Recovers abandoned/interrupted announcements stuck in 'processing' whose lease expired.
   * 2. Atomically claims queued announcements via FOR UPDATE SKIP LOCKED.
   * 3. Dispatches each claimed announcement safely with heartbeat lease renewal.
   */
  async tick(): Promise<void> {
    if (this.isDispatching) {
      return;
    }

    this.isDispatching = true;
    try {
      // Generate a unique fenced token for this tick session
      const ownerToken = `worker-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;

      // 1. Atomic lease recovery: claim abandoned processing announcements with expired lease
      const interrupted = await this.announcementRepo.claimInterruptedProcessingAnnouncements(
        ownerToken,
        5,
        120,
      );
      for (const item of interrupted) {
        if (!this.activeAnnouncementIds.has(item.id)) {
          logger.info('Resuming processing for abandoned announcement with expired lease', {
            id: item.id,
            ownerToken,
          });
          await this.processAnnouncement(item, ownerToken);
        }
      }

      // 2. Claim queued announcements with atomic FOR UPDATE SKIP LOCKED
      const claimed = await this.announcementRepo.claimQueuedAnnouncements(ownerToken, 5, 120);
      for (const announcement of claimed) {
        logger.info('Claimed queued announcement for dispatch', {
          id: announcement.id,
          ownerToken,
        });
        await this.processAnnouncement(announcement, ownerToken);
      }
    } catch (err) {
      logger.error('Error during announcement dispatcher tick', { err });
    } finally {
      this.isDispatching = false;
    }
  }
}
