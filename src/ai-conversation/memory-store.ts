import { logger } from '../shared/logger.js';
import type { ConversationContext, ConversationMessage } from './types.js';

/**
 * Calculates the milliseconds until the next 00:00:00 in Asia/Kolkata (IST = UTC+5:30).
 * India does not observe Daylight Saving Time, so the offset is always exactly +5 hours and 30 minutes.
 */
export function getMsUntilNextMidnightIST(now: Date = new Date()): number {
  const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);

  // Next calendar day at 00:00:00.000 in IST
  const nextMidnightIST = new Date(
    Date.UTC(
      istNow.getUTCFullYear(),
      istNow.getUTCMonth(),
      istNow.getUTCDate() + 1,
      0,
      0,
      0,
      0,
    ),
  );

  // Convert IST back to UTC epoch
  const nextMidnightUtcTimestamp = nextMidnightIST.getTime() - IST_OFFSET_MS;
  const diff = nextMidnightUtcTimestamp - now.getTime();
  return Math.max(1000, diff);
}

/**
 * Pure in-memory conversation storage for Chief Meow.
 * Strictly adheres to:
 * - Process memory only (no SQL, Redis, or disk storage).
 * - Scoped per (guildId, channelId, userId).
 * - Maximum context exchanges retention.
 * - Automatic daily memory reset at 00:00 Asia/Kolkata.
 * - Reset on bot restart.
 * - Background TTL pruning to prevent unbounded memory growth.
 */
export class AiMemoryStore {
  private conversations = new Map<string, ConversationContext>();
  private userLastRequest = new Map<string, number>();
  private userDailyCounts = new Map<string, number>();
  private inFlightUsers = new Set<string>();

  private midnightTimer: NodeJS.Timeout | null = null;
  private pruneInterval: NodeJS.Timeout | null = null;

  constructor(autoStartSchedulers = true) {
    if (autoStartSchedulers) {
      this.startMidnightScheduler();
      this.startPeriodicPruner();
    }
  }

  buildKey(guildId: string, channelId: string, userId: string): string {
    return `${guildId}:${channelId}:${userId}`;
  }

  /**
   * Retrieves or initializes the conversation context for a member in a specific channel.
   */
  getContext(guildId: string, channelId: string, userId: string): ConversationContext {
    const key = this.buildKey(guildId, channelId, userId);
    let ctx = this.conversations.get(key);
    if (!ctx) {
      ctx = {
        guildId,
        channelId,
        userId,
        messages: [],
        lastActiveTimestamp: 0,
      };
      this.conversations.set(key, ctx);
    }
    return ctx;
  }

  /**
   * Appends an exchange (user message + assistant reply) to the user's conversation context.
   * Enforces the maximum number of exchanges (sliding window).
   */
  addExchange(
    guildId: string,
    channelId: string,
    userId: string,
    userMessage: string,
    assistantReply: string,
    maxExchanges: number = 15,
    botMessageId?: string,
  ): void {
    const ctx = this.getContext(guildId, channelId, userId);
    const now = Date.now();

    const userEntry: ConversationMessage = {
      role: 'user',
      content: userMessage,
      timestamp: now,
    };

    const assistantEntry: ConversationMessage = {
      role: 'assistant',
      content: assistantReply,
      timestamp: now,
    };

    ctx.messages.push(userEntry, assistantEntry);
    ctx.lastActiveTimestamp = now;
    if (botMessageId) {
      ctx.lastBotMessageId = botMessageId;
    }

    // Keep only the latest `maxExchanges` (each exchange is 2 messages: user + assistant)
    const maxMessages = maxExchanges * 2;
    if (ctx.messages.length > maxMessages) {
      ctx.messages = ctx.messages.slice(-maxMessages);
    }
  }

  /**
   * Checks whether the user has an active conversational session in this channel
   * within the continuation window (e.g., 2 minutes / 120 seconds).
   * Requires a valid previous interaction (at least 1 completed exchange, i.e. 2 messages).
   */
  hasActiveContinuationSession(
    guildId: string,
    channelId: string,
    userId: string,
    continuationWindowMs: number,
  ): boolean {
    const key = this.buildKey(guildId, channelId, userId);
    const ctx = this.conversations.get(key);
    if (!ctx || ctx.messages.length < 2) {
      return false;
    }
    const elapsed = Date.now() - ctx.lastActiveTimestamp;
    return elapsed >= 0 && elapsed <= continuationWindowMs;
  }

  /**
   * Verifies if user is within the cooldown period.
   */
  checkCooldown(
    userId: string,
    cooldownSeconds: number,
  ): { inCooldown: boolean; remainingMs: number } {
    const last = this.userLastRequest.get(userId);
    if (!last) {
      return { inCooldown: false, remainingMs: 0 };
    }
    const elapsed = Date.now() - last;
    const cooldownMs = cooldownSeconds * 1000;
    if (elapsed < cooldownMs) {
      return { inCooldown: true, remainingMs: cooldownMs - elapsed };
    }
    return { inCooldown: false, remainingMs: 0 };
  }

  /**
   * Records the latest request timestamp for cooldown enforcement.
   */
  recordRequestTimestamp(userId: string): void {
    this.userLastRequest.set(userId, Date.now());
  }

  /**
   * Tracks daily request limits per user.
   */
  isDailyLimitReached(userId: string, dailyLimit: number): boolean {
    const count = this.userDailyCounts.get(userId) || 0;
    return count >= dailyLimit;
  }

  incrementDailyCount(userId: string): number {
    const count = (this.userDailyCounts.get(userId) || 0) + 1;
    this.userDailyCounts.set(userId, count);
    return count;
  }

  getDailyCount(userId: string): number {
    return this.userDailyCounts.get(userId) || 0;
  }

  /**
   * Concurrency lock to prevent duplicate simultaneous AI invocations for the same user.
   */
  acquireInFlight(userId: string): boolean {
    if (this.inFlightUsers.has(userId)) {
      return false;
    }
    this.inFlightUsers.add(userId);
    return true;
  }

  releaseInFlight(userId: string): void {
    this.inFlightUsers.delete(userId);
  }

  /**
   * Clears all in-memory conversation records, rate limits, and locks.
   */
  clearAllMemory(): void {
    const totalConversations = this.conversations.size;
    const totalUsersTracked = this.userDailyCounts.size;

    this.conversations.clear();
    this.userLastRequest.clear();
    this.userDailyCounts.clear();
    this.inFlightUsers.clear();

    logger.info('[AI_MEMORY] Midnight IST memory reset completed. All temporary memory cleared.', {
      clearedConversations: totalConversations,
      clearedUsers: totalUsersTracked,
    });
  }

  /**
   * Periodic pruning of inactive conversations older than TTL (e.g. 24 hours).
   */
  pruneStaleConversations(ttlMs: number = 24 * 60 * 60 * 1000): number {
    const now = Date.now();
    let pruned = 0;
    for (const [key, ctx] of this.conversations.entries()) {
      if (now - ctx.lastActiveTimestamp > ttlMs) {
        this.conversations.delete(key);
        pruned++;
      }
    }
    return pruned;
  }

  /**
   * Starts the midnight IST scheduler. Resets memory daily at 00:00 Asia/Kolkata.
   */
  startMidnightScheduler(): void {
    this.stopMidnightScheduler();

    const scheduleNext = () => {
      const msUntilMidnight = getMsUntilNextMidnightIST();
      this.midnightTimer = setTimeout(() => {
        try {
          this.clearAllMemory();
        } catch (err) {
          logger.error('[AI_MEMORY] Error during midnight memory reset', err);
        } finally {
          scheduleNext();
        }
      }, msUntilMidnight);

      if (this.midnightTimer.unref) {
        this.midnightTimer.unref();
      }
    };

    scheduleNext();
  }

  stopMidnightScheduler(): void {
    if (this.midnightTimer) {
      clearTimeout(this.midnightTimer);
      this.midnightTimer = null;
    }
  }

  /**
   * Starts the 15-minute background sweep to prune inactive conversations.
   */
  startPeriodicPruner(intervalMs: number = 15 * 60 * 1000): void {
    this.stopPeriodicPruner();
    this.pruneInterval = setInterval(() => {
      try {
        const pruned = this.pruneStaleConversations();
        if (pruned > 0) {
          logger.debug(`[AI_MEMORY] Pruned ${pruned} stale conversation sessions.`);
        }
      } catch (err) {
        logger.error('[AI_MEMORY] Error during periodic memory prune', err);
      }
    }, intervalMs);

    if (this.pruneInterval.unref) {
      this.pruneInterval.unref();
    }
  }

  stopPeriodicPruner(): void {
    if (this.pruneInterval) {
      clearInterval(this.pruneInterval);
      this.pruneInterval = null;
    }
  }

  /**
   * Completely stops all background timers.
   */
  destroy(): void {
    this.stopMidnightScheduler();
    this.stopPeriodicPruner();
    this.clearAllMemory();
  }

  // Getters for diagnostics/testing
  get conversationCount(): number {
    return this.conversations.size;
  }

  get userCount(): number {
    return this.userDailyCounts.size;
  }
}
