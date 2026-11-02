import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import {
  AdminAdjustmentResult,
  AdminOperation,
  ClaimDailyResult,
  ClaimWorkResult,
  DAILY_COOLDOWN_SECONDS,
  DAILY_REWARD_AMOUNT,
  LeaderboardEntry,
  STARTING_BALANCE,
  TransferResult,
  UserBalance,
  WORK_COOLDOWN_SECONDS,
} from '../types.js';

interface RawBalanceRow {
  guild_id: string;
  user_id: string;
  balance: string | number | bigint;
  last_daily_at: string | Date | null;
  last_work_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

export class EconomyRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Retrieves or auto-provisions a user's balance record with the default starting balance (B$250).
   */
  async getBalance(guildId: string, userId: string): Promise<UserBalance> {
    const existing = await this.pool.query<RawBalanceRow>(
      `SELECT guild_id, user_id, balance, last_daily_at, last_work_at, created_at, updated_at
       FROM bucks_balances
       WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );

    const existingRow = existing.rows[0];
    if (existingRow) {
      return this.mapBalanceRow(existingRow);
    }

    // Auto-provision with starting balance
    const inserted = await this.pool.query<RawBalanceRow>(
      `INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (guild_id, user_id)
       DO UPDATE SET updated_at = bucks_balances.updated_at
       RETURNING guild_id, user_id, balance, last_daily_at, last_work_at, created_at, updated_at;`,
      [guildId, userId, STARTING_BALANCE.toString()],
    );

    const insertedRow = inserted.rows[0];
    if (insertedRow) {
      return this.mapBalanceRow(insertedRow);
    }

    // Fallback re-fetch
    const refetched = await this.pool.query<RawBalanceRow>(
      `SELECT guild_id, user_id, balance, last_daily_at, last_work_at, created_at, updated_at
       FROM bucks_balances
       WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );
    const refetchedRow = refetched.rows[0];
    if (!refetchedRow) {
      throw new Error(`Failed to initialize balance for user ${userId} in guild ${guildId}`);
    }
    return this.mapBalanceRow(refetchedRow);
  }

  /**
   * Atomically claims the daily reward, enforcing cooldown and balance increment in PostgreSQL.
   */
  async claimDaily(
    guildId: string,
    userId: string,
    rewardAmount: bigint = DAILY_REWARD_AMOUNT,
    cooldownSeconds: number = DAILY_COOLDOWN_SECONDS,
  ): Promise<ClaimDailyResult> {
    const res = await this.pool.query<{
      success: boolean;
      remaining_seconds: number;
      new_balance: string | number | bigint;
      claimed_amount: string | number | bigint;
    }>(
      `SELECT success, remaining_seconds, new_balance, claimed_amount
       FROM fn_bucks_claim_daily($1, $2, $3, $4);`,
      [guildId, userId, rewardAmount.toString(), cooldownSeconds],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No result returned from fn_bucks_claim_daily');
    }
    return {
      success: Boolean(row.success),
      remainingSeconds: Number(row.remaining_seconds),
      newBalance: BigInt(row.new_balance),
      claimedAmount: BigInt(row.claimed_amount),
    };
  }

  /**
   * Atomically claims the work reward, enforcing cooldown and balance increment in PostgreSQL.
   */
  async claimWork(
    guildId: string,
    userId: string,
    rewardAmount: bigint,
    cooldownSeconds: number = WORK_COOLDOWN_SECONDS,
  ): Promise<ClaimWorkResult> {
    const res = await this.pool.query<{
      success: boolean;
      remaining_seconds: number;
      new_balance: string | number | bigint;
      claimed_amount: string | number | bigint;
    }>(
      `SELECT success, remaining_seconds, new_balance, claimed_amount
       FROM fn_bucks_claim_work($1, $2, $3, $4);`,
      [guildId, userId, rewardAmount.toString(), cooldownSeconds],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No result returned from fn_bucks_claim_work');
    }
    return {
      success: Boolean(row.success),
      remainingSeconds: Number(row.remaining_seconds),
      newBalance: BigInt(row.new_balance),
      claimedAmount: BigInt(row.claimed_amount),
    };
  }

  /**
   * Atomically transfers Bucks between two members with row-level locks and deadlock protection.
   */
  async transfer(
    guildId: string,
    senderId: string,
    recipientId: string,
    amount: bigint,
  ): Promise<TransferResult> {
    const res = await this.pool.query<{
      sender_balance: string | number | bigint;
      recipient_balance: string | number | bigint;
    }>(
      `SELECT sender_balance, recipient_balance
       FROM fn_bucks_transfer($1, $2, $3, $4);`,
      [guildId, senderId, recipientId, amount.toString()],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('No result returned from fn_bucks_transfer');
    }
    return {
      senderBalance: BigInt(row.sender_balance),
      recipientBalance: BigInt(row.recipient_balance),
      amount,
    };
  }

  /**
   * Atomically executes an owner-only admin balance adjustment and logs audit entry.
   */
  async adminAdjust(
    guildId: string,
    adminId: string,
    targetId: string,
    amount: bigint,
    operation: AdminOperation,
    reason: string,
  ): Promise<AdminAdjustmentResult> {
    const res = await this.pool.query<{ resulting_balance: string | number | bigint }>(
      `SELECT fn_bucks_admin_adjust($1, $2, $3, $4, $5, $6) AS resulting_balance;`,
      [guildId, adminId, targetId, amount.toString(), operation, reason],
    );

    const firstRow = res.rows[0];
    if (!firstRow) {
      throw new Error('No result returned from fn_bucks_admin_adjust');
    }
    const resultingBalance = BigInt(firstRow.resulting_balance);

    return {
      guildId,
      adminId,
      targetId,
      amount,
      operation,
      reason,
      resultingBalance,
      timestamp: new Date(),
    };
  }

  /**
   * Fetches the top member balances for the guild leaderboard.
   */
  async getLeaderboard(guildId: string, limit = 10): Promise<LeaderboardEntry[]> {
    const res = await this.pool.query<{ user_id: string; balance: string | number | bigint }>(
      `SELECT user_id, balance
       FROM bucks_balances
       WHERE guild_id = $1
       ORDER BY balance DESC, created_at ASC
       LIMIT $2;`,
      [guildId, limit],
    );

    return res.rows.map((row, index) => ({
      userId: row.user_id,
      balance: BigInt(row.balance),
      rank: index + 1,
    }));
  }

  private mapBalanceRow(row: RawBalanceRow): UserBalance {
    return {
      guildId: row.guild_id,
      userId: row.user_id,
      balance: BigInt(row.balance),
      lastDailyAt: row.last_daily_at ? new Date(row.last_daily_at) : null,
      lastWorkAt: row.last_work_at ? new Date(row.last_work_at) : null,
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
