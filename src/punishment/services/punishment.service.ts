import crypto from 'crypto';
import type pg from 'pg';
import {
  ChannelType,
  Client,
  Guild,
  GuildMember,
  PermissionsBitField,
  VoiceBasedChannel,
  VoiceState,
} from 'discord.js';
import { logger } from '../../shared/logger.js';
import { PunishmentRepository } from '../repositories/punishment.repository.js';
import type {
  CreatePunishmentInput,
  PunishmentStatusView,
  StartPunishmentOptions,
  VoicePunishmentRecord,
} from '../types.js';
import {
  DEFAULT_CHANNEL_INTERVAL_SECONDS,
  MIN_CHANNEL_INTERVAL_SECONDS,
  MAX_CHANNEL_INTERVAL_SECONDS,
  MAX_OVERALL_DURATION_SECONDS,
  MIN_OVERALL_DURATION_SECONDS,
} from '../types.js';

export {
  DEFAULT_CHANNEL_INTERVAL_SECONDS,
  MIN_CHANNEL_INTERVAL_SECONDS,
  MAX_CHANNEL_INTERVAL_SECONDS,
  MAX_OVERALL_DURATION_SECONDS,
  MIN_OVERALL_DURATION_SECONDS,
};

export interface DwellLeaseContext {
  punishmentId: string;
  workerId: string;
  heartbeatInterval: NodeJS.Timeout | null;
  lostOwnership: boolean;
  inFlightRenewal: Promise<boolean> | null;
  isStopped: boolean;
}

export class PunishmentService {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly dwellContexts = new Map<string, DwellLeaseContext>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly botInitiatedMoves = new Set<string>();
  readonly workerId = `worker_${process.pid}_${crypto.randomUUID()}`;
  private sweeperInterval: NodeJS.Timeout | null = null;
  private isSweeping = false;

  constructor(
    private readonly repository: PunishmentRepository = new PunishmentRepository(),
  ) {}

  /**
   * Inspects whether an active timer exists for this punishment on this worker instance.
   */
  hasTimer(punishmentId: string): boolean {
    return this.timers.has(punishmentId);
  }

  /**
   * Inspects whether an active heartbeat exists for this punishment on this worker instance.
   */
  hasHeartbeat(punishmentId: string): boolean {
    const ctx = this.dwellContexts.get(punishmentId);
    return Boolean(ctx && !ctx.isStopped && ctx.heartbeatInterval !== null);
  }

  /**
   * Starts a persistent dwell lease heartbeat for an active punishment.
   * Renews using an independent connection from this.repository.getPool()
   * (never on the session advisory PoolClient) to avoid connection contention.
   */
  startDwellHeartbeat(
    punishmentId: string,
    ttlSeconds = 45,
    intervalMs = 15_000,
  ): DwellLeaseContext {
    void this.stopDwellHeartbeat(punishmentId);

    const ctx: DwellLeaseContext = {
      punishmentId,
      workerId: this.workerId,
      heartbeatInterval: null,
      lostOwnership: false,
      inFlightRenewal: null,
      isStopped: false,
    };

    ctx.heartbeatInterval = setInterval(() => {
      if (ctx.isStopped || ctx.lostOwnership) {
        if (ctx.heartbeatInterval) {
          clearInterval(ctx.heartbeatInterval);
          ctx.heartbeatInterval = null;
        }
        return;
      }

      const renewalPromise = (async () => {
        try {
          // Dedicated query via pool (NEVER the checked-out PoolClient!)
          const renewed = await this.repository.renewExecutionLease(
            punishmentId,
            this.workerId,
            ttlSeconds,
            this.repository.getPool(),
          );
          if (!renewed) {
            ctx.lostOwnership = true;
            logger.warn(
              '[PUNISHMENT] Dwell lease heartbeat failed to renew; lease expired or claimed by another worker',
              { punishmentId, workerId: this.workerId },
            );
            this.clearPunishmentTimer(punishmentId);
            if (ctx.heartbeatInterval) {
              clearInterval(ctx.heartbeatInterval);
              ctx.heartbeatInterval = null;
            }
            return false;
          }
          return true;
        } catch (err) {
          logger.warn('[PUNISHMENT] Error renewing dwell lease in heartbeat', {
            punishmentId,
            err: err instanceof Error ? err.message : String(err),
          });
          return false;
        }
      })();

      ctx.inFlightRenewal = renewalPromise;
      void renewalPromise.finally(() => {
        if (ctx.inFlightRenewal === renewalPromise) {
          ctx.inFlightRenewal = null;
        }
      });
    }, intervalMs);

    this.dwellContexts.set(punishmentId, ctx);
    return ctx;
  }

  /**
   * Stops the dwell lease heartbeat for a punishment and awaits any in-flight renewal.
   */
  async stopDwellHeartbeat(punishmentId: string): Promise<void> {
    const ctx = this.dwellContexts.get(punishmentId);
    if (!ctx) return;

    ctx.isStopped = true;
    if (ctx.heartbeatInterval) {
      clearInterval(ctx.heartbeatInterval);
      ctx.heartbeatInterval = null;
    }

    if (ctx.inFlightRenewal) {
      await ctx.inFlightRenewal.catch(() => {});
      ctx.inFlightRenewal = null;
    }

    this.dwellContexts.delete(punishmentId);
  }

  /**
   * Serializes operations per punishment target to guarantee no concurrent state mutations.
   */
  async withLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
    while (this.locks.has(key)) {
      await this.locks.get(key);
    }

    let release: () => void = () => {};
    const lockPromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(key, lockPromise);

    try {
      return await operation();
    } finally {
      this.locks.delete(key);
      release();
    }
  }

  /**
   * Executes an operation with both in-process mutex and PostgreSQL session-level advisory lock
   * on a dedicated checked-out client.
   * If another process holds the advisory lock, the operation aborts and returns null.
   */
  async withDistributedLock<T>(
    lockKey: string,
    operation: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T | null> {
    return this.withLock(lockKey, async () => {
      let client: pg.PoolClient | null = null;
      let lockAcquired = false;

      try {
        client = await this.repository.checkoutClient();
        lockAcquired = await this.repository.tryAdvisoryLock(client, lockKey);

        if (!lockAcquired) {
          logger.warn('[PUNISHMENT] Could not acquire distributed advisory lock; aborting concurrent execution.', {
            lockKey,
          });
          return null;
        }

        return await operation(client);
      } catch (err) {
        logger.error('[PUNISHMENT] Error executing distributed locked operation', {
          lockKey,
          err: err instanceof Error ? err.message : String(err),
        });
        throw err;
      } finally {
        if (client) {
          if (lockAcquired) {
            try {
              await this.repository.unlockAdvisoryLock(client, lockKey);
              client.release();
            } catch (unlockErr) {
              logger.warn(
                '[PUNISHMENT] Failed to unlock advisory lock on release; destroying physical client connection.',
                {
                  lockKey,
                  err: unlockErr instanceof Error ? unlockErr.message : String(unlockErr),
                },
              );
              client.release(unlockErr instanceof Error ? unlockErr : true);
            }
          } else {
            client.release();
          }
        }
      }
    });
  }

  /**
   * Strict verification against the configured BOT_OWNER_ID.
   * Fails closed if BOT_OWNER_ID is unset.
   */
  verifyOwner(userId: string): { authorized: boolean; reason?: string } {
    const ownerId = process.env.BOT_OWNER_ID?.trim();

    if (!ownerId) {
      logger.warn(
        '[PUNISHMENT] BOT_OWNER_ID is not configured in the environment. Voice punishment controls are disabled.',
      );
      return {
        authorized: false,
        reason: 'BOT_OWNER_ID environment variable is not configured. Punishment controls are disabled.',
      };
    }

    if (userId !== ownerId) {
      logger.warn('[PUNISHMENT] Unauthorized punishment command attempt rejected.', {
        userId,
        configuredOwnerId: `${ownerId.slice(0, 4)}...`,
      });
      return {
        authorized: false,
        reason: 'Unauthorized: Only the verified bot owner can manage voice rotation punishments.',
      };
    }

    return { authorized: true };
  }

  /**
   * Discovers and deterministically sorts all eligible voice channels in the guild.
   */
  discoverEligibleVoiceChannels(guild: Guild): VoiceBasedChannel[] {
    const me = guild.members.me;
    if (!me) return [];

    const afkId = guild.afkChannelId;

    // Operating mode: Pilot Mode vs Normal Production Mode
    const isPilotMode = process.env.PUNISHMENT_PILOT_MODE === 'true';
    const pilotIdsStr = process.env.PUNISHMENT_PILOT_VOICE_CHANNEL_IDS?.trim();

    let pilotAllowlist: Set<string> | null = null;
    if (isPilotMode) {
      if (!pilotIdsStr) {
        logger.warn(
          '[PUNISHMENT] PUNISHMENT_PILOT_MODE is enabled but PUNISHMENT_PILOT_VOICE_CHANNEL_IDS is not configured.',
        );
        return [];
      }
      const parsed = pilotIdsStr.split(',').map((id) => id.trim()).filter(Boolean);
      if (parsed.length < 2) {
        logger.warn(
          '[PUNISHMENT] PUNISHMENT_PILOT_VOICE_CHANNEL_IDS must contain at least 2 valid channel IDs.',
        );
        return [];
      }
      pilotAllowlist = new Set(parsed);
    }

    const eligible = guild.channels.cache.filter((channel): channel is VoiceBasedChannel => {
      // 1. In pilot mode, strictly reject any channel outside the explicit allowlist
      if (isPilotMode) {
        if (!pilotAllowlist || !pilotAllowlist.has(channel.id)) {
          return false;
        }
      }

      // 2. Only standard voice channels (strictly exclude Stage channels, text channels, forums, etc.)
      if (channel.type !== ChannelType.GuildVoice) {
        return false;
      }

      // 3. Strictly exclude AFK channel
      if (afkId && channel.id === afkId) {
        return false;
      }

      // 4. Bot permissions in target voice channel (least privilege: ViewChannel, Connect, MoveMembers)
      const perms = channel.permissionsFor(me);
      if (!perms) return false;

      return (
        perms.has(PermissionsBitField.Flags.ViewChannel) &&
        perms.has(PermissionsBitField.Flags.Connect) &&
        perms.has(PermissionsBitField.Flags.MoveMembers)
      );
    });

    // Deterministic sort: rawPosition ASC, then channel id ASC
    return Array.from(eligible.values()).sort(
      (a, b) => a.rawPosition - b.rawPosition || a.id.localeCompare(b.id),
    );
  }

  /**
   * Starts a voice channel rotation punishment on a target member.
   */
  async startPunishment(
    guild: Guild,
    targetMember: GuildMember,
    options: StartPunishmentOptions,
  ): Promise<{ success: boolean; message: string; punishment?: VoicePunishmentRecord }> {
    const lockKey = `${guild.id}:${targetMember.id}`;

    const res = await this.withDistributedLock(lockKey, async (client) => {
      // 1. Verify owner authorization
      const auth = this.verifyOwner(options.ownerId);
      if (!auth.authorized) {
        return { success: false, message: auth.reason ?? 'Unauthorized.' };
      }

      // 2. Validate guild Move Members permission
      const me = guild.members.me;
      if (!me?.permissions.has(PermissionsBitField.Flags.MoveMembers)) {
        return {
          success: false,
          message: '❌ The bot lacks the `Move Members` permission in this server.',
        };
      }

      // 3. Validate target is currently in a voice channel
      if (!targetMember.voice.channel) {
        return {
          success: false,
          message: '❌ The target member is not currently connected to any voice channel in this server.',
        };
      }

      // 4. Check for existing active or paused punishment
      const existing = await this.repository.getActiveOrPausedPunishment(guild.id, targetMember.id, client);
      if (existing) {
        // SEC-CONCUR-02: Check if existing punishment is paused and has expired its overall deadline
        if (existing.status === 'paused' && Date.now() >= existing.overallDeadlineAt.getTime()) {
          logger.info('[PUNISHMENT] Existing punishment passed overall deadline; completing before new start.', {
            punishmentId: existing.id,
            targetUserId: targetMember.id,
          });
          await this.completePunishmentInternal(existing.id, guild, 'overall_deadline_expired', client);
        } else {
          return {
            success: false,
            message: `❌ Member <@${targetMember.id}> already has an active or paused rotation punishment (\`${existing.id}\`). Use \`/punish-stop\` first.`,
          };
        }
      }

      // 5. Discover eligible voice channels
      const eligibleChannels = this.discoverEligibleVoiceChannels(guild);
      if (eligibleChannels.length < 2) {
        return {
          success: false,
          message: `❌ Cannot start rotation: found only ${eligibleChannels.length} eligible voice channel(s). At least 2 eligible channels are required.`,
        };
      }

      // 6. Calculate durations & intervals
      const intervalSeconds = Math.min(
        Math.max(options.intervalSeconds ?? DEFAULT_CHANNEL_INTERVAL_SECONDS, MIN_CHANNEL_INTERVAL_SECONDS),
        MAX_CHANNEL_INTERVAL_SECONDS,
      );

      const defaultCycleDuration = eligibleChannels.length * intervalSeconds;
      const requestedDurationSeconds = options.durationMinutes
        ? options.durationMinutes * 60
        : defaultCycleDuration;

      const overallDurationSeconds = Math.min(
        Math.max(requestedDurationSeconds, MIN_OVERALL_DURATION_SECONDS),
        MAX_OVERALL_DURATION_SECONDS,
      );

      const overallDeadlineAt = new Date(Date.now() + overallDurationSeconds * 1000);

      // 7. Insert punishment into database
      const createInput: CreatePunishmentInput = {
        guildId: guild.id,
        targetUserId: targetMember.id,
        initiatingOwnerId: options.ownerId,
        orderedChannelIds: eligibleChannels.map((c) => c.id),
        channelIntervalSeconds: intervalSeconds,
        overallDurationSeconds,
        overallDeadlineAt,
        executionOwner: this.workerId,
        leaseTtlSeconds: 45,
      };

      const punishment = await this.repository.createPunishment(createInput, client);

      try {
        await this.repository.recordAuditLog(
          punishment.id,
          guild.id,
          targetMember.id,
          options.ownerId,
          'start',
          {
            channelCount: eligibleChannels.length,
            intervalSeconds,
            overallDurationSeconds,
            overallDeadlineAt: overallDeadlineAt.toISOString(),
          },
          client,
        );
      } catch (auditErr) {
        logger.warn('[PUNISHMENT] Failed to record start audit log; proceeding with timer arming', {
          punishmentId: punishment.id,
          err: auditErr instanceof Error ? auditErr.message : String(auditErr),
        });
      }

      // 8. Move target to the first channel
      const firstChannel = eligibleChannels[0];
      if (!firstChannel) {
        throw new Error('No eligible voice channels found in guild.');
      }
      await this.moveMemberSafely(targetMember, firstChannel.id);

      // 9. Arm scheduler for first rotation tick
      this.armRotationTimer(punishment, guild);

      // 10. Attempt to notify target via DM
      try {
        await targetMember.send({
          content: `⚠️ **Server Moderation Notice:** You have been placed under a Voice Channel Rotation Punishment in **${guild.name}**. You will be rotated through eligible voice channels every ${Math.round(
            intervalSeconds / 60,
          )} minute(s). Disconnecting will pause your punishment until you rejoin.`,
        });
      } catch {
        logger.debug('Could not deliver DM notification to punishment target.', {
          targetUserId: targetMember.id,
        });
      }

      logger.info('[PUNISHMENT] Voice rotation punishment started.', {
        punishmentId: punishment.id,
        guildId: guild.id,
        targetUserId: targetMember.id,
        channelCount: eligibleChannels.length,
        intervalSeconds,
        overallDurationSeconds,
      });

      return {
        success: true,
        message: `✅ Voice channel rotation punishment initiated for <@${targetMember.id}> across **${eligibleChannels.length}** channels (${Math.round(
          intervalSeconds / 60,
        )}m interval, deadline: <t:${Math.floor(overallDeadlineAt.getTime() / 1000)}:R>).`,
        punishment,
      };
    });

    return (
      res ?? {
        success: false,
        message: '❌ Could not acquire distributed execution lock. Another operation is in progress.',
      }
    );
  }

  /**
   * Retrieves the real-time status of a member's punishment.
   */
  async getStatus(guildId: string, targetUserId: string): Promise<PunishmentStatusView> {
    const punishment = await this.repository.getActiveOrPausedPunishment(guildId, targetUserId);
    if (!punishment) {
      return {
        found: false,
        channelsVisited: 0,
        totalChannels: 0,
        timeRemainingInChannelSeconds: 0,
        overallTimeRemainingSeconds: 0,
      };
    }

    const currentChannelId = punishment.orderedChannelIds[punishment.currentChannelIndex];
    const nextIndex = punishment.currentChannelIndex + 1;
    const nextChannelId =
      nextIndex < punishment.orderedChannelIds.length
        ? punishment.orderedChannelIds[nextIndex]
        : undefined;

    const now = Date.now();
    const overallTimeRemainingSeconds = Math.max(
      0,
      Math.ceil((punishment.overallDeadlineAt.getTime() - now) / 1000),
    );

    let timeRemainingInChannel = punishment.remainingChannelSeconds;
    if (punishment.status === 'active') {
      const elapsed = Math.floor((now - punishment.currentChannelStartTimestamp.getTime()) / 1000);
      timeRemainingInChannel = Math.max(0, punishment.remainingChannelSeconds - elapsed);
    }

    return {
      found: true,
      punishment,
      currentChannelId,
      nextChannelId,
      channelsVisited: punishment.currentChannelIndex,
      totalChannels: punishment.orderedChannelIds.length,
      timeRemainingInChannelSeconds: timeRemainingInChannel,
      overallTimeRemainingSeconds,
    };
  }

  /**
   * Lists all active and paused punishments for a guild.
   */
  async listPunishments(guildId: string): Promise<VoicePunishmentRecord[]> {
    return this.repository.listPunishmentsByGuild(guildId, ['active', 'paused']);
  }

  /**
   * Immediately stops and cancels an active or paused punishment.
   */
  async stopPunishment(
    guildId: string,
    targetUserId: string,
    ownerId: string,
    reason?: string,
  ): Promise<{ success: boolean; message: string }> {
    const lockKey = `${guildId}:${targetUserId}`;

    const res = await this.withDistributedLock(lockKey, async (client) => {
      const isTargetSelfOptOut = ownerId === targetUserId;
      const auth = this.verifyOwner(ownerId);
      if (!auth.authorized && !isTargetSelfOptOut) {
        return { success: false, message: auth.reason ?? 'Unauthorized.' };
      }

      const active = await this.repository.getActiveOrPausedPunishment(guildId, targetUserId, client);
      if (!active) {
        return {
          success: false,
          message: `❌ No active or paused punishment found for <@${targetUserId}> in this server.`,
        };
      }

      this.clearPunishmentTimer(active.id);
      const cancelReason =
        reason?.trim() ||
        (isTargetSelfOptOut
          ? 'Participant opted out of voice rotation test.'
          : 'Manually stopped by server owner.');
      await this.repository.cancelPunishment(active.id, cancelReason, client);
      if (active.executionOwner) {
        await this.repository.releaseExecutionLease(active.id, active.executionOwner, client);
      }

      await this.repository.recordAuditLog(
        active.id,
        guildId,
        targetUserId,
        ownerId,
        'stop',
        {
          reason: cancelReason,
          stoppedBy: isTargetSelfOptOut ? 'participant_opt_out' : 'owner_stop',
          actorId: ownerId,
        },
        client,
      );

      logger.info('[PUNISHMENT] Voice rotation punishment manually stopped.', {
        punishmentId: active.id,
        guildId,
        targetUserId,
        ownerId,
        reason: cancelReason,
      });

      return {
        success: true,
        message: `🛑 Voice rotation punishment for <@${targetUserId}> has been stopped and cancelled.`,
      };
    });

    return (
      res ?? {
        success: false,
        message: '❌ Could not acquire distributed execution lock. Another operation is in progress.',
      }
    );
  }

  /**
   * Safely moves a member, registering the action in botInitiatedMoves
   * to prevent voice-state race conditions.
   * Immediately clears entry on move rejection to prevent stale tracking.
   */
  async moveMemberSafely(member: GuildMember, channelId: string): Promise<boolean> {
    const key = `${member.id}:${channelId}`;
    this.botInitiatedMoves.add(key);

    try {
      await member.voice.setChannel(channelId);
      // On success, retain for a grace window in case gateway event is delayed or dropped
      setTimeout(() => {
        this.botInitiatedMoves.delete(key);
      }, 5000);
      return true;
    } catch (err) {
      // Immediately remove from tracking if the API call failed
      this.botInitiatedMoves.delete(key);
      logger.error('[PUNISHMENT] Failed to move member to voice channel', {
        targetUserId: member.id,
        channelId,
        err: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * Arms a single active timer for the punishment rotation.
   */
  private armRotationTimer(punishment: VoicePunishmentRecord, guild: Guild): void {
    this.clearPunishmentTimer(punishment.id);

    const now = Date.now();
    const deadlineMs = punishment.overallDeadlineAt.getTime() - now;

    // Check if overall deadline has already expired
    if (deadlineMs <= 0) {
      const lockKey = `${punishment.guildId}:${punishment.targetUserId}`;
      void this.withDistributedLock(lockKey, async (client) => {
        await this.completePunishmentInternal(punishment.id, guild, 'overall_deadline_expired', client);
      });
      return;
    }

    // Start dwell lease renewal heartbeat so this worker retains ownership throughout dwell period
    this.startDwellHeartbeat(punishment.id, 45, 15_000);

    const dwellMs = punishment.remainingChannelSeconds * 1000;
    const waitMs = Math.min(dwellMs, deadlineMs);

    const timer = setTimeout(() => {
      void this.advanceRotation(punishment.id, guild);
    }, waitMs);

    this.timers.set(punishment.id, timer);
  }

  /**
   * Clears any active timer and stops heartbeat context for a punishment.
   */
  clearPunishmentTimer(punishmentId: string): void {
    const existing = this.timers.get(punishmentId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(punishmentId);
    }
    const ctx = this.dwellContexts.get(punishmentId);
    if (ctx) {
      ctx.isStopped = true;
      if (ctx.heartbeatInterval) {
        clearInterval(ctx.heartbeatInterval);
        ctx.heartbeatInterval = null;
      }
      this.dwellContexts.delete(punishmentId);
    }
  }

  /**
   * Advances the rotation to the next eligible channel, or completes if finished.
   */
  async advanceRotation(punishmentId: string, guild: Guild): Promise<void> {
    const initialPunishment = await this.repository.getPunishmentById(punishmentId);
    if (!initialPunishment || initialPunishment.status !== 'active') {
      this.clearPunishmentTimer(punishmentId);
      return;
    }

    const lockKey = `${initialPunishment.guildId}:${initialPunishment.targetUserId}`;

    await this.withDistributedLock(lockKey, async (client) => {
      const punishment = await this.repository.getPunishmentById(punishmentId, client);
      if (!punishment || punishment.status !== 'active') {
        this.clearPunishmentTimer(punishmentId);
        return;
      }

      // Verify lease context and verify/re-acquire execution lease
      const ctx = this.dwellContexts.get(punishmentId);
      if (ctx?.lostOwnership) {
        logger.warn('[PUNISHMENT] Worker lost lease ownership during dwell period; aborting rotation', {
          punishmentId,
          workerId: this.workerId,
        });
        this.clearPunishmentTimer(punishmentId);
        return;
      }

      const leaseAcquired = await this.repository.acquireExecutionLease(
        punishmentId,
        this.workerId,
        45,
        client,
      );
      if (!leaseAcquired) {
        logger.warn('[PUNISHMENT] Could not acquire execution lease; another worker is advancing this punishment', {
          punishmentId,
          workerId: this.workerId,
        });
        this.clearPunishmentTimer(punishmentId);
        return;
      }

      // Ensure dwell lease heartbeat is active using pool
      this.startDwellHeartbeat(punishmentId, 45, 10_000);

      let timerReScheduled = false;

      try {
        // 1. Check overall deadline expiration
        const now = Date.now();
        if (now >= punishment.overallDeadlineAt.getTime()) {
          await this.completePunishmentInternal(punishmentId, guild, 'overall_deadline_expired', client);
          return;
        }

        // 2. Determine next channel index
        const nextIndex = punishment.currentChannelIndex + 1;

        // 3. If all channels completed, terminate rotation
        if (nextIndex >= punishment.orderedChannelIds.length) {
          await this.completePunishmentInternal(punishmentId, guild, 'all_channels_visited', client);
          return;
        }

        // 4. Locate target member
        let member: GuildMember | null = null;
        try {
          member = await guild.members.fetch(punishment.targetUserId);
        } catch {
          member = null;
        }

        // If member left server or is not in voice, pause rotation
        if (!member || !member.voice.channel) {
          await this.repository.pausePunishment(punishmentId, punishment.channelIntervalSeconds, client);
          this.clearPunishmentTimer(punishmentId);
          try {
            await this.repository.recordAuditLog(
              punishmentId,
              punishment.guildId,
              punishment.targetUserId,
              'system',
              'pause',
              { reason: 'target_disconnected_on_rotation_tick' },
              client,
            );
          } catch (auditErr) {
            logger.warn('[PUNISHMENT] Failed to record pause audit log on disconnect', { auditErr });
          }
          return;
        }

        // 5. Verify next channel exists and is accessible
        const targetChannelId = punishment.orderedChannelIds[nextIndex];
        if (!targetChannelId) {
          await this.completePunishmentInternal(punishmentId, guild, 'all_channels_visited', client);
          return;
        }
        const targetChannel = guild.channels.cache.get(targetChannelId);
        const me = guild.members.me;

        const isChannelValid = targetChannel && targetChannel.type === ChannelType.GuildVoice;
        const hasPermissions = isChannelValid && me && targetChannel.permissionsFor(me)?.has([
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.Connect,
          PermissionsBitField.Flags.MoveMembers,
        ]);

        if (!isChannelValid || !hasPermissions) {
          logger.error('[PUNISHMENT] Next voice channel is inaccessible or missing permissions. Pausing safely.', {
            punishmentId,
            channelId: targetChannelId,
            reason: !isChannelValid ? 'channel_inaccessible_or_deleted' : 'channel_missing_permissions',
          });
          this.clearPunishmentTimer(punishmentId);
          await this.repository.pausePunishment(punishmentId, punishment.remainingChannelSeconds, client);
          try {
            await this.repository.recordAuditLog(
              punishmentId,
              punishment.guildId,
              punishment.targetUserId,
              'system',
              'error',
              {
                reason: !isChannelValid ? 'channel_inaccessible_or_deleted' : 'channel_missing_permissions',
                channelId: targetChannelId,
              },
              client,
            );
          } catch (auditErr) {
            logger.warn('[PUNISHMENT] Failed to record channel error audit log', { auditErr });
          }
          return;
        }

        // Check if heartbeat reported lost ownership before moving member
        const currentCtx = this.dwellContexts.get(punishmentId);
        if (currentCtx?.lostOwnership) {
          logger.warn('[PUNISHMENT] Lost lease ownership before moving member; aborting tick', {
            punishmentId,
            workerId: this.workerId,
          });
          this.clearPunishmentTimer(punishmentId);
          return;
        }

        // 6. Move target to next channel
        const moved = await this.moveMemberSafely(member, targetChannelId);
        if (!moved) {
          logger.error('[PUNISHMENT] Move failed. Pausing punishment safely without advancing index.', {
            punishmentId,
            channelId: targetChannelId,
          });
          this.clearPunishmentTimer(punishmentId);
          await this.repository.pausePunishment(punishmentId, punishment.remainingChannelSeconds, client);
          try {
            await this.repository.recordAuditLog(
              punishmentId,
              punishment.guildId,
              punishment.targetUserId,
              'system',
              'error',
              { reason: 'move_failed_api_error', channelId: targetChannelId },
              client,
            );
          } catch (auditErr) {
            logger.warn('[PUNISHMENT] Failed to record move failure audit log', { auditErr });
          }
          return;
        }

        // Check if heartbeat reported lost ownership before CAS
        if (currentCtx?.lostOwnership) {
          logger.warn('[PUNISHMENT] Lost lease ownership after move but before CAS; triggering reconciliation', {
            punishmentId,
            workerId: this.workerId,
          });
          await this.reconcileCasFailure(punishmentId, punishment, targetChannelId, member, guild, client);
          return;
        }

        // 7. Atomic CAS progress update in database (preserves execution_owner = this.workerId for next dwell)
        const stepStartTime = new Date();
        const casSuccess = await this.repository.updateProgressCAS(
          punishmentId,
          punishment.currentChannelIndex,
          nextIndex,
          punishment.channelIntervalSeconds,
          stepStartTime,
          this.workerId,
          client,
        );

        if (!casSuccess) {
          logger.error(
            '[PUNISHMENT] CAS updateProgress rejected! Outdated worker or lease expired. Reconciling channel state.',
            {
              punishmentId,
              expectedIndex: punishment.currentChannelIndex,
              workerId: this.workerId,
            },
          );
          await this.reconcileCasFailure(punishmentId, punishment, targetChannelId, member, guild, client);
          return;
        }

        try {
          await this.repository.recordAuditLog(
            punishmentId,
            punishment.guildId,
            punishment.targetUserId,
            'system',
            'channel_move',
            { fromIndex: punishment.currentChannelIndex, toIndex: nextIndex, channelId: targetChannelId },
            client,
          );
        } catch (auditErr) {
          logger.warn('[PUNISHMENT] Failed to record channel_move audit log; proceeding with timer arming', {
            punishmentId,
            err: auditErr instanceof Error ? auditErr.message : String(auditErr),
          });
        }

        // 8. Schedule next tick (timerReScheduled = true so finally block preserves lease)
        timerReScheduled = true;
        this.armRotationTimer(
          {
            ...punishment,
            currentChannelIndex: nextIndex,
            remainingChannelSeconds: punishment.channelIntervalSeconds,
            currentChannelStartTimestamp: stepStartTime,
            executionOwner: this.workerId,
          },
          guild,
        );
      } finally {
        const activeCtx = this.dwellContexts.get(punishmentId);
        if (activeCtx?.inFlightRenewal) {
          await activeCtx.inFlightRenewal.catch(() => {});
        }

        if (!timerReScheduled) {
          await this.stopDwellHeartbeat(punishmentId);
          await this.repository.releaseExecutionLease(punishmentId, this.workerId, client).catch((err) => {
            logger.warn('[PUNISHMENT] Error releasing execution lease', { punishmentId, err });
          });
        }
      }
    });
  }

  /**
   * Reconciles channel state after a successful Discord move and failed CAS.
   * Enforces all checks: record status, permissions, actual channel, return value, audit logs.
   */
  private async reconcileCasFailure(
    punishmentId: string,
    originalPunishment: VoicePunishmentRecord,
    targetChannelId: string,
    member: GuildMember,
    guild: Guild,
    client: pg.PoolClient,
  ): Promise<void> {
    this.clearPunishmentTimer(punishmentId);
    await this.stopDwellHeartbeat(punishmentId);

    try {
      // 1. Fetch latest persisted punishment record
      const persisted = await this.repository.getPunishmentById(punishmentId, client);

      // 4. Never move member if record is cancelled, completed, paused, or missing
      if (!persisted) {
        logger.warn('[PUNISHMENT] Reconciliation skipped: record no longer exists in database', {
          punishmentId,
        });
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          { reason: 'cas_failed_record_missing_no_rollback', targetChannelId },
          client,
        );
        return;
      }

      if (persisted.status !== 'active') {
        logger.warn('[PUNISHMENT] Reconciliation skipped: record is not active', {
          punishmentId,
          persistedStatus: persisted.status,
        });
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_record_inactive_no_rollback',
            persistedStatus: persisted.status,
            targetChannelId,
          },
          client,
        );
        return;
      }

      // 7. Do not reverse another worker's legitimate move
      if (persisted.currentChannelIndex !== originalPunishment.currentChannelIndex) {
        logger.warn('[PUNISHMENT] Reconciliation skipped: record index was already advanced by another worker', {
          punishmentId,
          persistedIndex: persisted.currentChannelIndex,
          expectedIndex: originalPunishment.currentChannelIndex,
        });
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_index_advanced_no_rollback',
            persistedIndex: persisted.currentChannelIndex,
            targetChannelId,
          },
          client,
        );
        return;
      }

      const persistedChannelId = persisted.orderedChannelIds[persisted.currentChannelIndex];
      if (!persistedChannelId || persistedChannelId === targetChannelId) {
        return;
      }

      // 6. Verify the member's actual current channel before moving them
      if (member.voice.channelId !== targetChannelId) {
        logger.warn('[PUNISHMENT] Reconciliation skipped: member is not in the moved target channel', {
          punishmentId,
          actualChannelId: member.voice.channelId,
          targetChannelId,
        });
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_member_not_in_target_channel',
            actualChannelId: member.voice.channelId,
            targetChannelId,
          },
          client,
        );
        return;
      }

      // 5. Revalidate destination channel and bot permissions before rollback
      const destinationChannel = guild.channels.cache.get(persistedChannelId);
      const me = guild.members.me;
      const isChannelValid = destinationChannel && destinationChannel.type === ChannelType.GuildVoice;
      const hasPermissions = isChannelValid && me && destinationChannel.permissionsFor(me)?.has([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.Connect,
        PermissionsBitField.Flags.MoveMembers,
      ]);

      if (!isChannelValid || !hasPermissions) {
        logger.error('[PUNISHMENT] Destination channel invalid or missing permissions for rollback', {
          punishmentId,
          persistedChannelId,
          reason: !isChannelValid ? 'channel_inaccessible_or_deleted' : 'channel_missing_permissions',
        });
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_channel_reconciliation_failed',
            failureReason: !isChannelValid ? 'channel_inaccessible_or_deleted' : 'channel_missing_permissions',
            fromChannelId: targetChannelId,
            toChannelId: persistedChannelId,
          },
          client,
        );
        return;
      }

      // 8. Move member safely and check boolean return value
      logger.warn('[PUNISHMENT] Rolling back member to persisted channel after CAS failure', {
        punishmentId,
        fromChannelId: targetChannelId,
        toChannelId: persistedChannelId,
      });
      const rollbackSuccess = await this.moveMemberSafely(member, persistedChannelId);

      if (rollbackSuccess) {
        // 9. Record cas_failed_channel_reconciled ONLY if rollback actually succeeds
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_channel_reconciled',
            targetChannelId,
            fromChannelId: targetChannelId,
            toChannelId: persistedChannelId,
          },
          client,
        );
      } else {
        // 10. Record distinct failure error if rollback failed
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_channel_reconciliation_failed',
            failureReason: 'discord_move_rejected',
            fromChannelId: targetChannelId,
            toChannelId: persistedChannelId,
          },
          client,
        );
      }
    } catch (reconcileErr) {
      logger.error('[PUNISHMENT] Error executing CAS reconciliation', {
        punishmentId,
        err: reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr),
      });
      try {
        await this.repository.recordAuditLog(
          punishmentId,
          originalPunishment.guildId,
          originalPunishment.targetUserId,
          'system',
          'error',
          {
            reason: 'cas_failed_channel_reconciliation_failed',
            failureReason: reconcileErr instanceof Error ? reconcileErr.message : String(reconcileErr),
            fromChannelId: targetChannelId,
          },
          client,
        );
      } catch {
        // Ignored
      }
    }
  }

  /**
   * Internal completion handler.
   * Guarantees distributed lock protection, atomic database state transition,
   * and single-execution notification/audit delivery.
   */
  private async completePunishmentInternal(
    punishmentId: string,
    guild: Guild,
    reason: 'all_channels_visited' | 'overall_deadline_expired',
    client?: pg.PoolClient | pg.Pool,
  ): Promise<void> {
    this.clearPunishmentTimer(punishmentId);

    if (!client) {
      const punishment = await this.repository.getPunishmentById(punishmentId);
      if (!punishment || punishment.status === 'completed' || punishment.status === 'cancelled') {
        return;
      }
      const lockKey = `${punishment.guildId}:${punishment.targetUserId}`;
      await this.withDistributedLock(lockKey, async (lockedClient) => {
        await this.completePunishmentInternal(punishmentId, guild, reason, lockedClient);
      });
      return;
    }

    const punishment = await this.repository.getPunishmentById(punishmentId, client);
    if (!punishment || punishment.status === 'completed' || punishment.status === 'cancelled') {
      return;
    }

    const updated = await this.repository.completePunishment(punishmentId, client);
    if (!updated) {
      // Another worker or event already transitioned the status to completed
      return;
    }

    try {
      await this.repository.recordAuditLog(
        punishmentId,
        punishment.guildId,
        punishment.targetUserId,
        'system',
        'complete',
        { reason },
        client,
      );
    } catch (auditErr) {
      logger.warn('[PUNISHMENT] Failed to record complete audit log', {
        punishmentId,
        err: auditErr instanceof Error ? auditErr.message : String(auditErr),
      });
    }

    logger.info('[PUNISHMENT] Voice rotation punishment completed.', {
      punishmentId,
      guildId: punishment.guildId,
      targetUserId: punishment.targetUserId,
      reason,
    });

    try {
      const member = await guild.members.fetch(punishment.targetUserId);
      await member.send({
        content: `ℹ️ Your Voice Channel Rotation Punishment in **${guild.name}** has completed.`,
      });
    } catch {
      // Target DM failed, ignore
    }
  }

  /**
   * Handles Discord VoiceStateUpdate events to manage pause and resume transitions.
   */
  async handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    const member = newState.member ?? oldState.member;
    if (!member || member.user.bot) return;

    const guild = newState.guild ?? oldState.guild;
    const lockKey = `${guild.id}:${member.id}`;

    await this.withDistributedLock(lockKey, async (client) => {
      const punishment = await this.repository.getActiveOrPausedPunishment(guild.id, member.id, client);
      if (!punishment) return;

      const expectedChannelId = punishment.orderedChannelIds[punishment.currentChannelIndex];
      if (!expectedChannelId) {
        await this.completePunishmentInternal(punishment.id, guild, 'all_channels_visited', client);
        return;
      }

      // 1. Genuine Target Disconnect (left voice completely)
      if (oldState.channelId && !newState.channelId) {
        if (punishment.status === 'active') {
          this.clearPunishmentTimer(punishment.id);
          const elapsed = Math.floor(
            (Date.now() - punishment.currentChannelStartTimestamp.getTime()) / 1000,
          );
          const remainingSeconds = Math.max(0, punishment.remainingChannelSeconds - elapsed);

          await this.repository.pausePunishment(punishment.id, remainingSeconds, client);
          try {
            await this.repository.recordAuditLog(
              punishment.id,
              guild.id,
              member.id,
              'system',
              'pause',
              { reason: 'target_disconnected', remainingSeconds },
              client,
            );
          } catch (auditErr) {
            logger.warn('[PUNISHMENT] Failed to record disconnect pause audit log', {
              punishmentId: punishment.id,
              err: auditErr instanceof Error ? auditErr.message : String(auditErr),
            });
          }

          logger.info('[PUNISHMENT] Target disconnected from voice; punishment paused.', {
            punishmentId: punishment.id,
            targetUserId: member.id,
            remainingSeconds,
          });
        }
        return;
      }

      // 2. Target Reconnects or Joins Voice from Disconnected state
      if (!oldState.channelId && newState.channelId) {
        // Check if overall deadline expired while disconnected
        if (Date.now() >= punishment.overallDeadlineAt.getTime()) {
          await this.completePunishmentInternal(punishment.id, guild, 'overall_deadline_expired', client);
          return;
        }

        // Resume punishment claiming execution lease
        const resumeTime = new Date();
        await this.repository.acquireExecutionLease(punishment.id, this.workerId, 45, client);
        await this.repository.resumePunishment(punishment.id, resumeTime, client);
        try {
          await this.repository.recordAuditLog(
            punishment.id,
            guild.id,
            member.id,
            'system',
            'resume',
            { joinedChannelId: newState.channelId, expectedChannelId },
            client,
          );
        } catch (auditErr) {
          logger.warn('[PUNISHMENT] Failed to record reconnect resume audit log; proceeding with timer arming', {
            punishmentId: punishment.id,
            err: auditErr instanceof Error ? auditErr.message : String(auditErr),
          });
        }

        // Instantly move them to expected current rotation channel
        if (newState.channelId !== expectedChannelId) {
          await this.moveMemberSafely(member, expectedChannelId);
        }

        this.armRotationTimer(
          {
            ...punishment,
            status: 'active',
            currentChannelStartTimestamp: resumeTime,
          },
          guild,
        );

        logger.info('[PUNISHMENT] Target reconnected to voice; punishment resumed.', {
          punishmentId: punishment.id,
          targetUserId: member.id,
          remainingSeconds: punishment.remainingChannelSeconds,
        });
        return;
      }

      // 3. Target Switched Channels while in Voice
      if (oldState.channelId && newState.channelId && oldState.channelId !== newState.channelId) {
        const moveKey = `${member.id}:${newState.channelId}`;

        // If this move was initiated by the bot, ignore it!
        if (this.botInitiatedMoves.has(moveKey)) {
          this.botInitiatedMoves.delete(moveKey);
          return;
        }

        // Target voluntarily attempted to switch channels during active punishment!
        // Snap them immediately back to the expected rotation channel.
        if (punishment.status === 'active' && newState.channelId !== expectedChannelId) {
          logger.warn('[PUNISHMENT] Target attempted manual channel switch; snapping back.', {
            targetUserId: member.id,
            attemptedChannelId: newState.channelId,
            expectedChannelId,
          });
          await this.moveMemberSafely(member, expectedChannelId);
        }
      }
    });
  }

  /**
   * Recovers active and paused punishments upon bot startup / redeployment.
   */
  async recoverActivePunishments(client: Client): Promise<void> {
    logger.info('[PUNISHMENT] Recovering voice rotation punishments on startup...');
    const records = await this.repository.listAllActiveOrPaused();

    for (const record of records) {
      const lockKey = `${record.guildId}:${record.targetUserId}`;

      await this.withDistributedLock(lockKey, async (dbClient) => {
        try {
          const current = await this.repository.getPunishmentById(record.id, dbClient);
          if (!current || (current.status !== 'active' && current.status !== 'paused')) {
            return;
          }

          // Acquire execution lease (45s) to coordinate startup recovery across workers
          const leaseAcquired = await this.repository.acquireExecutionLease(
            current.id,
            this.workerId,
            45,
            dbClient,
          );
          if (!leaseAcquired) {
            logger.info('[PUNISHMENT] Recovery skipped; lease held by another worker.', {
              punishmentId: current.id,
            });
            return;
          }

          let timerArmed = false;
          try {
            const guild = client.guilds.cache.get(current.guildId);
            if (!guild) {
              logger.warn('[PUNISHMENT] Guild not found during recovery; keeping paused.', {
                punishmentId: current.id,
                guildId: current.guildId,
              });
              return;
            }

            // Check if overall deadline expired while bot was offline
            if (Date.now() >= current.overallDeadlineAt.getTime()) {
              await this.completePunishmentInternal(current.id, guild, 'overall_deadline_expired', dbClient);
              return;
            }

            let member: GuildMember | null = null;
            try {
              member = await guild.members.fetch(current.targetUserId);
            } catch {
              member = null;
            }

            if (member?.voice.channel) {
              // Target is in voice: resume active timer
              const expectedChannelId = current.orderedChannelIds[current.currentChannelIndex];
              if (expectedChannelId && member.voice.channelId !== expectedChannelId) {
                await this.moveMemberSafely(member, expectedChannelId);
              }

              const resumeTime = new Date();
              await this.repository.resumePunishment(current.id, resumeTime, dbClient);
              timerArmed = true;
              this.armRotationTimer(
                {
                  ...current,
                  status: 'active',
                  currentChannelStartTimestamp: resumeTime,
                  executionOwner: this.workerId,
                },
                guild,
              );
              logger.info('[PUNISHMENT] Active punishment recovered and timer armed.', {
                punishmentId: current.id,
                targetUserId: current.targetUserId,
              });
            } else {
              // Target is not in voice: ensure status is paused
              if (current.status === 'active') {
                await this.repository.pausePunishment(current.id, current.remainingChannelSeconds, dbClient);
              }
              logger.info('[PUNISHMENT] Target not in voice on recovery; state set to paused.', {
                punishmentId: current.id,
                targetUserId: current.targetUserId,
              });
            }
          } finally {
            if (!timerArmed) {
              await this.repository.releaseExecutionLease(current.id, this.workerId, dbClient).catch((err) => {
                logger.warn('[PUNISHMENT] Error releasing lease during recovery', { punishmentId: current.id, err });
              });
            }
          }
        } catch (err) {
          logger.error('[PUNISHMENT] Error recovering punishment record', {
            punishmentId: record.id,
            err: err instanceof Error ? err.message : String(err),
          });
        }
      });
    }
  }

  /**
   * Resumes a paused voice rotation punishment for a target member.
   * Owner-only. Verifies destination channel validity and bot permissions before moving member.
   */
  async resumePunishmentCommand(
    guild: Guild,
    targetMember: GuildMember,
    ownerId: string,
  ): Promise<{ success: boolean; message: string }> {
    const lockKey = `${guild.id}:${targetMember.id}`;

    const res = await this.withDistributedLock(lockKey, async (client) => {
      // 1. Authorize owner
      const auth = this.verifyOwner(ownerId);
      if (!auth.authorized) {
        return { success: false, message: auth.reason ?? 'Unauthorized.' };
      }

      // 2. Fetch active or paused punishment
      const punishment = await this.repository.getActiveOrPausedPunishment(guild.id, targetMember.id, client);
      if (!punishment) {
        return {
          success: false,
          message: `❌ No active or paused punishment found for <@${targetMember.id}> in this server.`,
        };
      }

      if (punishment.status === 'active') {
        return {
          success: false,
          message: `ℹ️ Punishment for <@${targetMember.id}> is already active and rotating.`,
        };
      }

      // 3. Check overall deadline expiration
      const now = Date.now();
      if (now >= punishment.overallDeadlineAt.getTime()) {
        await this.completePunishmentInternal(punishment.id, guild, 'overall_deadline_expired', client);
        return {
          success: false,
          message: `⚠️ Punishment for <@${targetMember.id}> has already passed its overall deadline and has been marked completed.`,
        };
      }

      // 4. Verify target is in voice
      if (!targetMember.voice.channel) {
        return {
          success: false,
          message: `❌ Cannot resume: <@${targetMember.id}> is not currently connected to any voice channel.`,
        };
      }

      // 5. Verify current rotation destination channel
      const destinationChannelId = punishment.orderedChannelIds[punishment.currentChannelIndex];
      if (!destinationChannelId) {
        await this.completePunishmentInternal(punishment.id, guild, 'all_channels_visited', client);
        return {
          success: false,
          message: `ℹ️ Punishment has visited all channels and has been completed.`,
        };
      }

      const destinationChannel = guild.channels.cache.get(destinationChannelId);
      const me = guild.members.me;

      const isChannelValid = destinationChannel && destinationChannel.type === ChannelType.GuildVoice;
      const hasPermissions = isChannelValid && me && destinationChannel.permissionsFor(me)?.has([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.Connect,
        PermissionsBitField.Flags.MoveMembers,
      ]);

      if (!isChannelValid || !hasPermissions) {
        return {
          success: false,
          message: `❌ Cannot resume: destination channel <#${destinationChannelId}> is deleted, inaccessible, or the bot lacks required permissions (ViewChannel, Connect, MoveMembers).`,
        };
      }

      // 6. Move member to current channel if not already there
      if (targetMember.voice.channelId !== destinationChannelId) {
        const moved = await this.moveMemberSafely(targetMember, destinationChannelId);
        if (!moved) {
          return {
            success: false,
            message: `❌ Failed to move <@${targetMember.id}> to <#${destinationChannelId}>. Discord API error or permission failure.`,
          };
        }
      }

      // 7. Resume in database claiming execution lease
      const resumeTime = new Date();
      await this.repository.acquireExecutionLease(punishment.id, this.workerId, 45, client);
      await this.repository.resumePunishment(punishment.id, resumeTime, client);

      try {
        await this.repository.recordAuditLog(
          punishment.id,
          guild.id,
          targetMember.id,
          ownerId,
          'resume',
          {
            manual: true,
            resumedBy: ownerId,
            channelId: destinationChannelId,
            remainingChannelSeconds: punishment.remainingChannelSeconds,
          },
          client,
        );
      } catch (auditErr) {
        logger.warn('[PUNISHMENT] Failed to record resume audit log; proceeding with timer arming', {
          punishmentId: punishment.id,
          err: auditErr instanceof Error ? auditErr.message : String(auditErr),
        });
      }

      // 8. Arm rotation timer
      this.armRotationTimer(
        {
          ...punishment,
          status: 'active',
          currentChannelStartTimestamp: resumeTime,
          executionOwner: this.workerId,
        },
        guild,
      );

      logger.info('[PUNISHMENT] Voice rotation punishment manually resumed by owner.', {
        punishmentId: punishment.id,
        guildId: guild.id,
        targetUserId: targetMember.id,
        ownerId,
      });

      return {
        success: true,
        message: `▶️ Voice rotation punishment for <@${targetMember.id}> has been resumed in <#${destinationChannelId}> (${punishment.remainingChannelSeconds}s remaining in this channel).`,
      };
    });

    return (
      res ?? {
        success: false,
        message: '❌ Could not acquire distributed execution lock. Another operation is in progress.',
      }
    );
  }

  /**
   * Starts a recurring background sweeper (default 60s) to complete expired paused punishments
   * and reconcile unmanaged active punishment timers.
   */
  startExpirationSweeper(client: Client, intervalMs = 60_000): void {
    if (this.sweeperInterval) {
      clearInterval(this.sweeperInterval);
    }

    this.sweeperInterval = setInterval(() => {
      void this.sweepPunishments(client);
    }, intervalMs);

    logger.info('[PUNISHMENT] Expired punishment sweeper started', { intervalMs });
  }

  /**
   * Stops the recurring background sweeper.
   */
  stopExpirationSweeper(): void {
    if (this.sweeperInterval) {
      clearInterval(this.sweeperInterval);
      this.sweeperInterval = null;
      logger.info('[PUNISHMENT] Expired punishment sweeper stopped.');
    }
  }

  /**
   * Performs a single sweep over expired paused punishments and unmanaged active punishments.
   * Avoids overlapping runs using an in-process guard flag and coordinates
   * across multiple instances using withDistributedLock.
   */
  async sweepPunishments(client: Client): Promise<void> {
    if (this.isSweeping) {
      return;
    }
    this.isSweeping = true;

    try {
      await this.sweepExpiredPausedPunishmentsInternal(client);
      await this.reconcileActivePunishmentsInternal(client);
    } catch (err) {
      logger.error('[PUNISHMENT] Error in sweepPunishments', {
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isSweeping = false;
    }
  }

  /**
   * Backward-compatible method to sweep only expired paused punishments.
   */
  async sweepExpiredPausedPunishments(client: Client): Promise<void> {
    if (this.isSweeping) {
      return;
    }
    this.isSweeping = true;
    try {
      await this.sweepExpiredPausedPunishmentsInternal(client);
    } finally {
      this.isSweeping = false;
    }
  }

  /**
   * Reconciles active punishments across all guilds.
   * If an active punishment does NOT have a running timer on this worker,
   * coordinates via distributed lock and arms a rotation timer
   * preserving remaining dwell time and overall deadline.
   */
  async reconcileActivePunishments(client: Client): Promise<void> {
    if (this.isSweeping) {
      return;
    }
    this.isSweeping = true;
    try {
      await this.reconcileActivePunishmentsInternal(client);
    } finally {
      this.isSweeping = false;
    }
  }

  private async sweepExpiredPausedPunishmentsInternal(client: Client): Promise<void> {
    const expired = await this.repository.listExpiredPausedPunishments();
    for (const record of expired) {
      const lockKey = `${record.guildId}:${record.targetUserId}`;
      await this.withDistributedLock(lockKey, async (dbClient) => {
        const fresh = await this.repository.getPunishmentById(record.id, dbClient);
        if (fresh && fresh.status === 'paused' && Date.now() >= fresh.overallDeadlineAt.getTime()) {
          const guild = client.guilds.cache.get(record.guildId);
          if (guild) {
            await this.completePunishmentInternal(record.id, guild, 'overall_deadline_expired', dbClient);
          } else {
            // Guild not in cache; still complete in database
            const updated = await this.repository.completePunishment(record.id, dbClient);
            if (updated) {
              try {
                await this.repository.recordAuditLog(
                  record.id,
                  record.guildId,
                  record.targetUserId,
                  'system',
                  'complete',
                  { reason: 'overall_deadline_expired_guild_unavailable' },
                  dbClient,
                );
              } catch (auditErr) {
                logger.warn('[PUNISHMENT] Failed to record audit log in sweep', { auditErr });
              }
            }
          }
        }
      });
    }
  }

  private async reconcileActivePunishmentsInternal(client: Client): Promise<void> {
    const activePunishments = await this.repository.listActivePunishments();
    for (const record of activePunishments) {
      // Ensure only one timer exists per punishment on this worker
      if (this.timers.has(record.id)) {
        continue;
      }

      const lockKey = `${record.guildId}:${record.targetUserId}`;
      await this.withDistributedLock(lockKey, async (dbClient) => {
        // Double-check timer presence after acquiring lock
        if (this.timers.has(record.id)) {
          return;
        }

        const fresh = await this.repository.getPunishmentById(record.id, dbClient);
        if (!fresh || fresh.status !== 'active') {
          return;
        }

        // Check and claim execution lease (45s TTL).
        // If another worker owns a valid unexpired lease during dwell period, acquisition fails and we skip!
        const leaseAcquired = await this.repository.acquireExecutionLease(
          fresh.id,
          this.workerId,
          45,
          dbClient,
        );
        if (!leaseAcquired) {
          // Another worker owns an active dwell lease; skip recovery on this instance
          return;
        }

        const guild = client.guilds.cache.get(fresh.guildId);
        if (!guild) {
          logger.warn('[PUNISHMENT] Guild unavailable during active punishment reconciliation', {
            punishmentId: fresh.id,
            guildId: fresh.guildId,
          });
          await this.repository.releaseExecutionLease(fresh.id, this.workerId, dbClient).catch(() => {});
          return;
        }

        // Check if overall deadline expired while unscheduled
        if (Date.now() >= fresh.overallDeadlineAt.getTime()) {
          await this.completePunishmentInternal(fresh.id, guild, 'overall_deadline_expired', dbClient);
          return;
        }

        let member: GuildMember | null = null;
        try {
          member = await guild.members.fetch(fresh.targetUserId);
        } catch {
          member = null;
        }

        // If member is not in voice, transition to paused
        if (!member || !member.voice.channel) {
          const elapsed = Math.floor(
            (Date.now() - fresh.currentChannelStartTimestamp.getTime()) / 1000,
          );
          const remainingSeconds = Math.max(0, fresh.remainingChannelSeconds - elapsed);
          await this.repository.pausePunishment(fresh.id, remainingSeconds, dbClient);
          try {
            await this.repository.recordAuditLog(
              fresh.id,
              fresh.guildId,
              fresh.targetUserId,
              'system',
              'pause',
              { reason: 'reconciliation_target_not_in_voice', remainingSeconds },
              dbClient,
            );
          } catch (auditErr) {
            logger.warn('[PUNISHMENT] Failed to record pause audit log during reconciliation', { auditErr });
          }
          return;
        }

        // Compute remaining dwell time preserving original overall deadline
        const elapsedSeconds = Math.max(
          0,
          Math.floor((Date.now() - fresh.currentChannelStartTimestamp.getTime()) / 1000),
        );
        const remainingDwellSeconds = Math.max(1, fresh.remainingChannelSeconds - elapsedSeconds);

        this.armRotationTimer(
          {
            ...fresh,
            remainingChannelSeconds: remainingDwellSeconds,
            executionOwner: this.workerId,
          },
          guild,
        );

        logger.info('[PUNISHMENT] Reconciled and armed timer for active punishment', {
          punishmentId: fresh.id,
          workerId: this.workerId,
          remainingDwellSeconds,
        });
      });
    }
  }

  /**
   * Stops all in-memory timers and heartbeats during graceful shutdown.
   */
  stopAllTimers(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();

    for (const ctx of this.dwellContexts.values()) {
      ctx.isStopped = true;
      if (ctx.heartbeatInterval) {
        clearInterval(ctx.heartbeatInterval);
        ctx.heartbeatInterval = null;
      }
    }
    this.dwellContexts.clear();
  }
}

let activePunishmentServiceInstance: PunishmentService | null = null;

export function getActivePunishmentService(): PunishmentService {
  if (!activePunishmentServiceInstance) {
    activePunishmentServiceInstance = new PunishmentService();
  }
  return activePunishmentServiceInstance;
}

export function setActivePunishmentService(service: PunishmentService | null): void {
  activePunishmentServiceInstance = service;
}
