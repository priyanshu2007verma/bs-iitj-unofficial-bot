import { logger } from '../shared/logger.js';
import { AiClient } from './ai-client.js';
import { AiMemoryStore } from './memory-store.js';
import { CHIEF_MEOW_SYSTEM_PROMPT, buildPromptMessages } from './personality.js';
import type {
  AiConversationConfig,
  GenerateReplyOptions,
  GenerateReplyResult,
} from './types.js';

export const DISCORD_MESSAGE_MAX_LENGTH = 2000;

export class AiConversationService {
  private config: AiConversationConfig;
  private memory: AiMemoryStore;
  private client: AiClient;

  constructor(config: AiConversationConfig, memory?: AiMemoryStore, client?: AiClient) {
    this.config = config;
    this.memory = memory || new AiMemoryStore(true);
    this.client = client || new AiClient(this.config);
  }

  /**
   * Indicates whether the AI conversation engine is active and ready to process messages.
   * Strictly disabled if required credentials or configuration are absent.
   */
  isEnabled(): boolean {
    return this.config.enabled && Boolean(this.config.apiKey && this.config.apiKey.trim() !== '');
  }

  /**
   * Checks whether the user has an ongoing conversational flow in this channel.
   */
  hasActiveContinuation(guildId: string, channelId: string, userId: string): boolean {
    if (!this.isEnabled()) return false;
    return this.memory.hasActiveContinuationSession(
      guildId,
      channelId,
      userId,
      this.config.continuationWindowMs,
    );
  }

  /**
   * Processes a user interaction and generates Chief Meow's response.
   */
  async handleMessage(options: GenerateReplyOptions): Promise<GenerateReplyResult> {
    if (!this.isEnabled()) {
      return {
        success: false,
        reason: this.config.enabled ? 'missing_api_key' : 'disabled',
      };
    }

    const trimmedMessage = options.userMessage.trim();
    if (!trimmedMessage) {
      return { success: false, reason: 'empty_input' };
    }

    // 1. Check Per-User Cooldown
    const cooldown = this.memory.checkCooldown(options.userId, this.config.userCooldownSeconds);
    if (cooldown.inCooldown) {
      logger.debug('[AI_CONVERSATION] User message dropped due to active cooldown', {
        userId: options.userId,
        remainingMs: cooldown.remainingMs,
      });
      return {
        success: false,
        reason: 'cooldown',
        cooldownRemainingMs: cooldown.remainingMs,
      };
    }

    // 2. Check Daily Limit per User
    if (this.memory.isDailyLimitReached(options.userId, this.config.dailyUserLimit)) {
      logger.info('[AI_CONVERSATION] User daily request limit reached', {
        userId: options.userId,
        limit: this.config.dailyUserLimit,
      });
      return {
        success: true,
        reason: 'daily_limit',
        replyText: 'Bhai aaj ka quota khatam ho gaya tera. Kal aana ab 💀',
      };
    }

    // 3. Acquire In-Flight Concurrency Lock
    if (!this.memory.acquireInFlight(options.userId)) {
      logger.debug('[AI_CONVERSATION] In-flight request already in progress for user', {
        userId: options.userId,
      });
      return { success: false, reason: 'in_flight' };
    }

    // Mark cooldown timestamp
    this.memory.recordRequestTimestamp(options.userId);

    const startTime = Date.now();
    try {
      // 4. Retrieve Prior Conversation Context
      const context = this.memory.getContext(options.guildId, options.channelId, options.userId);

      // 5. Construct Prompt History
      const promptMessages = buildPromptMessages(
        CHIEF_MEOW_SYSTEM_PROMPT,
        context.messages,
        options.username,
        trimmedMessage,
      );

      // 6. Invoke AI Provider
      let replyText = await this.client.generateCompletion(promptMessages);

      // Clean up markdown quotes or backticks if LLM mistakenly enclosed the whole response
      if (
        (replyText.startsWith('"') && replyText.endsWith('"')) ||
        (replyText.startsWith("'") && replyText.endsWith("'"))
      ) {
        replyText = replyText.slice(1, -1).trim();
      }

      // Enforce Discord 2000 character limit
      if (replyText.length > DISCORD_MESSAGE_MAX_LENGTH) {
        replyText = replyText.slice(0, DISCORD_MESSAGE_MAX_LENGTH - 4) + '...';
      }

      // 7. Update In-Memory Context & Increment Daily Count
      this.memory.addExchange(
        options.guildId,
        options.channelId,
        options.userId,
        trimmedMessage,
        replyText,
        this.config.maxContextExchanges,
      );
      this.memory.incrementDailyCount(options.userId);

      const durationMs = Date.now() - startTime;
      logger.info('[AI_CONVERSATION] Generated response successfully', {
        provider: this.config.provider,
        model: this.config.model,
        durationMs,
        responseLength: replyText.length,
      });

      return {
        success: true,
        replyText,
      };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      logger.error('[AI_CONVERSATION] Failed to generate AI reply', {
        error: errorMsg,
        provider: this.config.provider,
        model: this.config.model,
      });

      const isRateLimit = errorMsg.includes('429');
      const fallbackReply = isRateLimit
        ? 'Bhai thoda aaram se, Groq ki sans phool gayi hai (Rate limit reached) 💀'
        : 'Dimag hang ho gaya mera, ek second baad bol 💀';

      return {
        success: false,
        reason: 'error',
        error: errorMsg,
        replyText: fallbackReply,
      };
    } finally {
      this.memory.releaseInFlight(options.userId);
    }
  }

  /**
   * Returns memory store for diagnostics, testing, or maintenance.
   */
  getMemoryStore(): AiMemoryStore {
    return this.memory;
  }

  /**
   * Graceful shutdown of memory timers and state.
   */
  stop(): void {
    this.memory.destroy();
  }
}
