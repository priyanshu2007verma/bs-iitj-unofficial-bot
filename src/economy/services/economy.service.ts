import { logger } from '../../shared/logger.js';
import { EconomyRepository } from '../repositories/economy.repository.js';
import {
  AdminAdjustmentResult,
  AdminOperation,
  ClaimDailyResult,
  ClaimWorkResult,
  CURRENCY_SYMBOL,
  LeaderboardEntry,
  MAX_TRANSACTION_AMOUNT,
  ShopItem,
  TransferResult,
  UserBalance,
  WORK_MAX_REWARD,
  WORK_MIN_REWARD,
} from '../types.js';

export class EconomyService {
  private readonly repository: EconomyRepository;

  constructor(repository: EconomyRepository = new EconomyRepository()) {
    this.repository = repository;
  }

  /**
   * Formats a Bucks amount as B$X (e.g. B$250 or B$1,500).
   */
  formatBucks(amount: bigint | number): string {
    const value = typeof amount === 'bigint' ? amount : BigInt(amount);
    return `${CURRENCY_SYMBOL}${value.toLocaleString('en-US')}`;
  }

  /**
   * Formats seconds into human-readable duration (e.g. "23 hours, 45 minutes" or "12 minutes, 4 seconds").
   */
  formatRemainingDuration(totalSeconds: number): string {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remSeconds = seconds % 60;

    const parts: string[] = [];
    if (hours > 0) {
      parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
    }
    if (minutes > 0 || hours > 0) {
      parts.push(`${minutes} minute${minutes === 1 ? '' : 's'}`);
    }
    if (parts.length === 0 || (hours === 0 && minutes < 5)) {
      parts.push(`${remSeconds} second${remSeconds === 1 ? '' : 's'}`);
    }

    return parts.join(', ');
  }

  /**
   * Generates a random work reward integer between WORK_MIN_REWARD and WORK_MAX_REWARD inclusive.
   */
  getRandomWorkReward(): bigint {
    const min = Number(WORK_MIN_REWARD);
    const max = Number(WORK_MAX_REWARD);
    const reward = Math.floor(Math.random() * (max - min + 1)) + min;
    return BigInt(reward);
  }

  /**
   * Retrieves or initializes the balance for a member in a guild.
   */
  async getBalance(guildId: string, userId: string, isBot = false): Promise<UserBalance> {
    if (isBot) {
      throw new Error('Bots cannot participate in the Bucks economy.');
    }
    return this.repository.getBalance(guildId, userId);
  }

  /**
   * Claims the daily reward (B$100, 24-hour cooldown).
   */
  async claimDaily(guildId: string, userId: string, isBot = false): Promise<ClaimDailyResult> {
    if (isBot) {
      throw new Error('Bots cannot participate in the Bucks economy.');
    }
    return this.repository.claimDaily(guildId, userId);
  }

  /**
   * Claims the work reward (B$20-60, 1-hour cooldown).
   */
  async claimWork(
    guildId: string,
    userId: string,
    isBot = false,
    predeterminedReward?: bigint,
  ): Promise<ClaimWorkResult> {
    if (isBot) {
      throw new Error('Bots cannot participate in the Bucks economy.');
    }
    const reward = predeterminedReward ?? this.getRandomWorkReward();
    return this.repository.claimWork(guildId, userId, reward);
  }

  /**
   * Transfers Bucks between two guild members safely.
   */
  async transfer(
    guildId: string,
    senderId: string,
    recipientId: string,
    amount: bigint,
    isRecipientBot = false,
  ): Promise<TransferResult> {
    if (isRecipientBot) {
      throw new Error('Cannot transfer Bucks to a bot.');
    }

    if (senderId === recipientId) {
      throw new Error('You cannot transfer Bucks to yourself.');
    }

    if (amount <= 0n) {
      throw new Error('Transfer amount must be a positive integer.');
    }

    if (amount > MAX_TRANSACTION_AMOUNT) {
      throw new Error(
        `Transfer amount exceeds maximum limit of ${this.formatBucks(MAX_TRANSACTION_AMOUNT)}.`,
      );
    }

    try {
      return await this.repository.transfer(guildId, senderId, recipientId, amount);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('SELF_TRANSFER_NOT_ALLOWED')) {
        throw new Error('You cannot transfer Bucks to yourself.');
      }
      if (msg.includes('INSUFFICIENT_BALANCE')) {
        throw new Error('Insufficient balance to complete this transfer.');
      }
      if (msg.includes('INVALID_AMOUNT')) {
        throw new Error('Transfer amount must be a positive integer.');
      }
      throw error;
    }
  }

  /**
   * Fetches the guild leaderboard ranking.
   */
  async getLeaderboard(guildId: string, limit = 10): Promise<LeaderboardEntry[]> {
    return this.repository.getLeaderboard(guildId, limit);
  }

  /**
   * Strict authorization for owner-only commands.
   * Only matches BOT_OWNER_ID env var. If missing, admin mutations are disabled.
   */
  verifyBotOwner(userId: string): { authorized: boolean; reason?: string } {
    const ownerId = process.env.BOT_OWNER_ID?.trim();

    if (!ownerId) {
      logger.warn(
        '[ECONOMY] BOT_OWNER_ID is not configured in the environment. Owner admin mutations are disabled.',
      );
      return {
        authorized: false,
        reason: 'BOT_OWNER_ID environment variable is not configured. Admin commands are disabled.',
      };
    }

    if (userId !== ownerId) {
      logger.warn('[ECONOMY] Unauthorized owner-only command execution attempt rejected.', {
        userId,
        configuredOwnerId: `${ownerId.slice(0, 4)}...`,
      });
      return {
        authorized: false,
        reason: 'Unauthorized: You are not authorized to use owner-only commands.',
      };
    }

    return { authorized: true };
  }

  /**
   * Executes an owner-only admin mutation (add, remove, set, give-me).
   */
  async executeAdminAdjustment(params: {
    guildId: string;
    adminId: string;
    targetId: string;
    amount: bigint;
    operation: AdminOperation;
    reason: string;
    isTargetBot?: boolean;
  }): Promise<AdminAdjustmentResult> {
    const { guildId, adminId, targetId, amount, operation, reason, isTargetBot } = params;

    const auth = this.verifyBotOwner(adminId);
    if (!auth.authorized) {
      throw new Error(auth.reason ?? 'Unauthorized: Server-side owner check failed.');
    }

    if (isTargetBot) {
      throw new Error('Bots cannot have economy balances.');
    }

    if (!reason || reason.trim().length === 0) {
      throw new Error('A non-empty reason is required for admin balance adjustments.');
    }

    if (operation === 'SET') {
      if (amount < 0n) {
        throw new Error('Set balance amount cannot be negative.');
      }
    } else {
      if (amount <= 0n) {
        throw new Error('Adjustment amount must be a positive integer.');
      }
    }

    if (amount > MAX_TRANSACTION_AMOUNT) {
      throw new Error(
        `Adjustment amount exceeds maximum limit of ${this.formatBucks(MAX_TRANSACTION_AMOUNT)}.`,
      );
    }

    try {
      const result = await this.repository.adminAdjust(
        guildId,
        adminId,
        targetId,
        amount,
        operation,
        reason.trim(),
      );

      logger.info('[ECONOMY] Admin adjustment executed successfully', {
        guildId,
        adminId,
        targetId,
        operation,
        amount: amount.toString(),
        reason: reason.trim(),
        resultingBalance: result.resultingBalance.toString(),
      });

      return result;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('INSUFFICIENT_BALANCE')) {
        throw new Error('Target user has insufficient balance to deduct the requested amount.');
      }
      throw error;
    }
  }

  /**
   * Returns items available in the server shop.
   */
  getShopCatalog(): ShopItem[] {
    return [
      {
        id: 'vip_role',
        name: '👑 VIP Role',
        description: 'Special VIP status role and distinctive badge in the server.',
        price: 5000n,
        type: 'role',
        benefits: 'Custom server role, exclusive VIP status, and priority standing.',
        stackable: false,
      },
      {
        id: 'custom_color',
        name: '🎨 Custom Color Flair',
        description: 'Personalized embed color and flair styling on bot profile cards.',
        price: 1500n,
        type: 'cosmetic',
        benefits: 'Choose from 8 curated hex flair colors anytime via /use item:custom_color.',
        stackable: false,
      },
      {
        id: 'hall_of_fame',
        name: '🌟 Hall of Fame Shoutout',
        description: 'Pinned highlight in the community announcements channel.',
        price: 3000n,
        type: 'service',
        benefits: 'Staff-reviewed custom announcement celebrating your achievement.',
        stackable: false,
      },
      {
        id: 'shiba_charm',
        name: '🐕 Chancellor Shiba Charm',
        description: 'A virtual lucky charm item for the economy profile.',
        price: 500n,
        type: 'collectible',
        benefits: 'Permanent collector badge on your /balance wallet card.',
        stackable: false,
      },
    ];
  }
}
