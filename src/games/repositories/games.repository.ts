import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import { STARTING_BALANCE } from '../../economy/types.js';
import {
  DAILY_SOLO_BUCKS_CAP,
  type GamePlayerStats,
  type GameSession,
  type GameState,
  type GameStatus,
  type GameType,
} from '../types.js';

interface RawGameSessionRow {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  game_type: GameType;
  status: GameStatus;
  host_user_id: string;
  opponent_user_id: string | null;
  current_turn_user_id: string | null;
  winner_user_id: string | null;
  bet_amount: string | number | bigint;
  escrow_locked: boolean;
  state: GameState;
  expires_at: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
}

interface RawGamePlayerStatsRow {
  guild_id: string;
  user_id: string;
  games_played: number;
  games_won: number;
  current_streak: number;
  best_streak: number;
  total_bucks_won: string | number | bigint;
  daily_bucks_earned: string | number | bigint;
  daily_reset_date: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
}

export interface CreateGameSessionInput {
  guildId: string;
  channelId: string;
  gameType: GameType;
  status: GameStatus;
  hostUserId: string;
  opponentUserId: string | null;
  currentTurnUserId: string | null;
  betAmount: bigint;
  state: GameState;
  expiresAt: Date;
}

export interface LockEscrowResult {
  ok: boolean;
  insufficientUserId?: string;
}

export interface SettleMatchResult {
  session: GameSession;
  awardedBucks: bigint;
  dailyCapReached: boolean;
}

export class GamesRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  getPool(): pg.Pool {
    return this.pool;
  }

  async createSession(input: CreateGameSessionInput): Promise<GameSession> {
    const res = await this.pool.query<RawGameSessionRow>(
      `INSERT INTO game_sessions (
        guild_id, channel_id, game_type, status, host_user_id, opponent_user_id,
        current_turn_user_id, bet_amount, escrow_locked, state, expires_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, $9::jsonb, $10)
      RETURNING *;`,
      [
        input.guildId,
        input.channelId,
        input.gameType,
        input.status,
        input.hostUserId,
        input.opponentUserId,
        input.currentTurnUserId,
        input.betAmount.toString(),
        JSON.stringify(input.state),
        input.expiresAt.toISOString(),
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to create game session');
    }
    return this.mapSessionRow(row);
  }

  async updateSessionMessageId(sessionId: string, messageId: string): Promise<void> {
    await this.pool.query(
      `UPDATE game_sessions
       SET message_id = $2, updated_at = NOW()
       WHERE id = $1;`,
      [sessionId, messageId],
    );
  }

  async getSessionById(sessionId: string): Promise<GameSession | null> {
    const res = await this.pool.query<RawGameSessionRow>(
      `SELECT * FROM game_sessions WHERE id = $1;`,
      [sessionId],
    );
    const row = res.rows[0];
    return row ? this.mapSessionRow(row) : null;
  }

  async lockSessionForUpdate(client: pg.PoolClient, sessionId: string): Promise<GameSession | null> {
    const res = await client.query<RawGameSessionRow>(
      `SELECT * FROM game_sessions WHERE id = $1 FOR UPDATE;`,
      [sessionId],
    );
    const row = res.rows[0];
    return row ? this.mapSessionRow(row) : null;
  }

  async updateSessionProgress(
    client: pg.PoolClient,
    sessionId: string,
    updates: {
      status?: GameStatus;
      currentTurnUserId?: string | null;
      state?: GameState;
      expiresAt?: Date;
      escrowLocked?: boolean;
    },
  ): Promise<GameSession> {
    const res = await client.query<RawGameSessionRow>(
      `UPDATE game_sessions
       SET status = COALESCE($2, status),
           current_turn_user_id = CASE WHEN $3::boolean THEN $4 ELSE current_turn_user_id END,
           state = COALESCE($5::jsonb, state),
           expires_at = COALESCE($6, expires_at),
           escrow_locked = COALESCE($7, escrow_locked),
           updated_at = NOW()
       WHERE id = $1
       RETURNING *;`,
      [
        sessionId,
        updates.status ?? null,
        updates.currentTurnUserId !== undefined,
        updates.currentTurnUserId ?? null,
        updates.state ? JSON.stringify(updates.state) : null,
        updates.expiresAt ? updates.expiresAt.toISOString() : null,
        updates.escrowLocked ?? null,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Game session ${sessionId} not found during update`);
    }
    return this.mapSessionRow(row);
  }

  /**
   * Locks both duel players' balance rows in sorted user_id order to prevent deadlocks,
   * verifies sufficient balance, deducts bet_amount, and logs GAME_WAGER transactions.
   */
  async lockEscrowForDuel(
    client: pg.PoolClient,
    session: GameSession,
  ): Promise<LockEscrowResult> {
    if (session.betAmount <= 0n) {
      return { ok: true };
    }
    if (!session.opponentUserId) {
      throw new Error('Cannot lock duel escrow without an opponent');
    }

    const playerIds = [session.hostUserId, session.opponentUserId].sort();

    // Provision rows in sorted order to avoid lock inversion
    for (const userId of playerIds) {
      await client.query(
        `INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
         VALUES ($1, $2, $3, NOW(), NOW())
         ON CONFLICT (guild_id, user_id) DO NOTHING;`,
        [session.guildId, userId, STARTING_BALANCE.toString()],
      );
    }

    // Lock both balance rows in sorted user_id order
    const balances = new Map<string, bigint>();
    for (const userId of playerIds) {
      const res = await client.query<{ balance: string | number | bigint }>(
        `SELECT balance
         FROM bucks_balances
         WHERE guild_id = $1 AND user_id = $2
         FOR UPDATE;`,
        [session.guildId, userId],
      );
      const row = res.rows[0];
      const balance = row ? BigInt(row.balance) : 0n;
      balances.set(userId, balance);
    }

    for (const userId of playerIds) {
      const bal = balances.get(userId) ?? 0n;
      if (bal < session.betAmount) {
        return { ok: false, insufficientUserId: userId };
      }
    }

    for (const userId of playerIds) {
      await client.query(
        `UPDATE bucks_balances
         SET balance = balance - $3, updated_at = NOW()
         WHERE guild_id = $1 AND user_id = $2;`,
        [session.guildId, userId, session.betAmount.toString()],
      );

      await client.query(
        `INSERT INTO bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
         VALUES ($1, $2, NULL, $3, 'GAME_WAGER', $4);`,
        [
          session.guildId,
          userId,
          session.betAmount.toString(),
          `${session.gameType} wager escrow (session ${session.id})`,
        ],
      );
    }

    await client.query(
      `UPDATE game_sessions
       SET escrow_locked = TRUE, updated_at = NOW()
       WHERE id = $1;`,
      [session.id],
    );

    return { ok: true };
  }

  /**
   * Settles a completed, cancelled, or expired match atomically:
   * - Pays out betAmount * 2 on duel win, or refunds betAmount to both players on draw/expiration/cancel.
   * - Enforces the 200 B$/day IST cap for solo/trivia wins.
   * - Updates game_player_stats (games_played, games_won, streaks, total_bucks_won, daily_bucks_earned).
   */
  async settleMatchAndRecordStats(
    client: pg.PoolClient,
    params: {
      session: GameSession;
      outcome: 'win' | 'draw' | 'cancelled' | 'expired' | 'trivia_win';
      winnerUserId: string | null;
      state: GameState;
      soloRewardAmount?: bigint;
    },
  ): Promise<SettleMatchResult> {
    const { session, outcome, winnerUserId, state, soloRewardAmount = 0n } = params;

    let nextStatus: GameStatus = 'completed';
    if (outcome === 'cancelled') nextStatus = 'cancelled';
    if (outcome === 'expired') nextStatus = 'expired';

    let awardedBucks = 0n;
    let dailyCapReached = false;

    // 1. Settle duel escrow if locked
    if (session.escrowLocked && session.betAmount > 0n) {
      if (outcome === 'win' && winnerUserId) {
        const payout = session.betAmount * 2n;
        await this.creditPlayerBalance(
          client,
          session.guildId,
          winnerUserId,
          payout,
          'GAME_WIN',
          `${session.gameType} duel victory (session ${session.id})`,
        );
        awardedBucks = payout;
      } else if (session.opponentUserId) {
        const refundIds = [session.hostUserId, session.opponentUserId].sort();
        for (const userId of refundIds) {
          await this.creditPlayerBalance(
            client,
            session.guildId,
            userId,
            session.betAmount,
            'GAME_REFUND',
            `${session.gameType} wager refund (${outcome}, session ${session.id})`,
          );
        }
      }
    }

    // 2. Settle solo/trivia reward with daily IST cap (200 B$/day)
    if (outcome === 'trivia_win' && winnerUserId && soloRewardAmount > 0n) {
      const todayIst = await this.getCurrentIstDateString(client);
      await this.ensureStatsRow(client, session.guildId, winnerUserId, todayIst);

      const statsRes = await client.query<{
        daily_bucks_earned: string | number | bigint;
        daily_reset_date: string | Date;
      }>(
        `SELECT daily_bucks_earned, daily_reset_date::text AS daily_reset_date
         FROM game_player_stats
         WHERE guild_id = $1 AND user_id = $2
         FOR UPDATE;`,
        [session.guildId, winnerUserId],
      );

      const statsRow = statsRes.rows[0];
      const resetDateStr = statsRow ? String(statsRow.daily_reset_date).slice(0, 10) : todayIst;
      const currentDaily =
        statsRow && resetDateStr === todayIst ? BigInt(statsRow.daily_bucks_earned) : 0n;

      const remaining = DAILY_SOLO_BUCKS_CAP > currentDaily ? DAILY_SOLO_BUCKS_CAP - currentDaily : 0n;
      const actualAward = soloRewardAmount < remaining ? soloRewardAmount : remaining;
      dailyCapReached = actualAward < soloRewardAmount;

      if (actualAward > 0n) {
        await this.creditPlayerBalance(
          client,
          session.guildId,
          winnerUserId,
          actualAward,
          'GAME_TRIVIA',
          `Rapid Trivia reward (session ${session.id})`,
        );
        awardedBucks = actualAward;
      }

      await client.query(
        `UPDATE game_player_stats
         SET games_played = games_played + 1,
             games_won = games_won + 1,
             current_streak = current_streak + 1,
             best_streak = GREATEST(best_streak, current_streak + 1),
             total_bucks_won = total_bucks_won + $3,
             daily_bucks_earned = $4,
             daily_reset_date = $5::date,
             updated_at = NOW()
         WHERE guild_id = $1 AND user_id = $2;`,
        [
          session.guildId,
          winnerUserId,
          actualAward.toString(),
          (currentDaily + actualAward).toString(),
          todayIst,
        ],
      );
    }

    // 3. Record duel stats on win or draw
    if ((outcome === 'win' || outcome === 'draw') && session.opponentUserId) {
      const todayIst = await this.getCurrentIstDateString(client);
      const playerIds = [session.hostUserId, session.opponentUserId].sort();
      for (const userId of playerIds) {
        await this.ensureStatsRow(client, session.guildId, userId, todayIst);
      }

      if (outcome === 'win' && winnerUserId) {
        const loserUserId =
          winnerUserId === session.hostUserId ? session.opponentUserId : session.hostUserId;

        for (const userId of playerIds) {
          if (userId === winnerUserId) {
            await client.query(
              `UPDATE game_player_stats
               SET games_played = games_played + 1,
                   games_won = games_won + 1,
                   current_streak = current_streak + 1,
                   best_streak = GREATEST(best_streak, current_streak + 1),
                   total_bucks_won = total_bucks_won + $3,
                   updated_at = NOW()
               WHERE guild_id = $1 AND user_id = $2;`,
              [session.guildId, userId, awardedBucks.toString()],
            );
          } else if (userId === loserUserId) {
            await client.query(
              `UPDATE game_player_stats
               SET games_played = games_played + 1,
                   current_streak = 0,
                   updated_at = NOW()
               WHERE guild_id = $1 AND user_id = $2;`,
              [session.guildId, userId],
            );
          }
        }
      } else if (outcome === 'draw') {
        for (const userId of playerIds) {
          await client.query(
            `UPDATE game_player_stats
             SET games_played = games_played + 1,
                 updated_at = NOW()
             WHERE guild_id = $1 AND user_id = $2;`,
            [session.guildId, userId],
          );
        }
      }
    }

    // 4. Finalize game_sessions row
    const updatedRes = await client.query<RawGameSessionRow>(
      `UPDATE game_sessions
       SET status = $2,
           winner_user_id = $3,
           current_turn_user_id = NULL,
           escrow_locked = FALSE,
           state = $4::jsonb,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *;`,
      [session.id, nextStatus, winnerUserId, JSON.stringify(state)],
    );

    const updatedRow = updatedRes.rows[0];
    if (!updatedRow) {
      throw new Error(`Failed to finalize game session ${session.id}`);
    }

    return {
      session: this.mapSessionRow(updatedRow),
      awardedBucks,
      dailyCapReached,
    };
  }

  /**
   * Sweeps expired pending/active sessions, marks them expired, and atomically refunds locked escrows.
   */
  async expireStaleSessions(limit = 50): Promise<GameSession[]> {
    const client = await this.pool.connect();
    const expiredSessions: GameSession[] = [];

    try {
      await client.query('BEGIN');

      const res = await client.query<RawGameSessionRow>(
        `SELECT *
         FROM game_sessions
         WHERE status IN ('pending', 'active')
           AND expires_at <= NOW()
         ORDER BY expires_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED;`,
        [limit],
      );

      for (const row of res.rows) {
        const session = this.mapSessionRow(row);
        const settled = await this.settleMatchAndRecordStats(client, {
          session,
          outcome: 'expired',
          winnerUserId: null,
          state: session.state,
        });
        expiredSessions.push(settled.session);
      }

      await client.query('COMMIT');
      return expiredSessions;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async getPlayerStats(guildId: string, userId: string): Promise<GamePlayerStats | null> {
    const res = await this.pool.query<RawGamePlayerStatsRow>(
      `SELECT guild_id, user_id, games_played, games_won, current_streak, best_streak,
              total_bucks_won, daily_bucks_earned, daily_reset_date::text AS daily_reset_date,
              created_at, updated_at
       FROM game_player_stats
       WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );

    const row = res.rows[0];
    if (!row) {
      return null;
    }

    return {
      guildId: row.guild_id,
      userId: row.user_id,
      gamesPlayed: Number(row.games_played),
      gamesWon: Number(row.games_won),
      currentStreak: Number(row.current_streak),
      bestStreak: Number(row.best_streak),
      totalBucksWon: BigInt(row.total_bucks_won),
      dailyBucksEarned: BigInt(row.daily_bucks_earned),
      dailyResetDate: String(row.daily_reset_date).slice(0, 10),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }

  private async getCurrentIstDateString(client: pg.PoolClient): Promise<string> {
    const res = await client.query<{ ist_date: string }>(
      `SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date::text AS ist_date;`,
    );
    return res.rows[0]?.ist_date.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
  }

  private async ensureStatsRow(
    client: pg.PoolClient,
    guildId: string,
    userId: string,
    todayIst: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO game_player_stats (guild_id, user_id, daily_reset_date)
       VALUES ($1, $2, $3::date)
       ON CONFLICT (guild_id, user_id) DO NOTHING;`,
      [guildId, userId, todayIst],
    );
  }

  private async creditPlayerBalance(
    client: pg.PoolClient,
    guildId: string,
    userId: string,
    amount: bigint,
    txType: string,
    reason: string,
  ): Promise<void> {
    if (amount <= 0n) return;

    await client.query(
      `INSERT INTO bucks_balances (guild_id, user_id, balance, created_at, updated_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (guild_id, user_id) DO NOTHING;`,
      [guildId, userId, STARTING_BALANCE.toString()],
    );

    await client.query(
      `SELECT balance FROM bucks_balances WHERE guild_id = $1 AND user_id = $2 FOR UPDATE;`,
      [guildId, userId],
    );

    await client.query(
      `UPDATE bucks_balances
       SET balance = balance + $3, updated_at = NOW()
       WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId, amount.toString()],
    );

    await client.query(
      `INSERT INTO bucks_transactions (guild_id, sender_id, recipient_id, amount, type, reason)
       VALUES ($1, NULL, $2, $3, $4, $5);`,
      [guildId, userId, amount.toString(), txType, reason],
    );
  }

  private mapSessionRow(row: RawGameSessionRow): GameSession {
    return {
      id: row.id,
      guildId: row.guild_id,
      channelId: row.channel_id,
      messageId: row.message_id,
      gameType: row.game_type,
      status: row.status,
      hostUserId: row.host_user_id,
      opponentUserId: row.opponent_user_id,
      currentTurnUserId: row.current_turn_user_id,
      winnerUserId: row.winner_user_id,
      betAmount: BigInt(row.bet_amount),
      escrowLocked: Boolean(row.escrow_locked),
      state: row.state,
      expiresAt: new Date(row.expires_at),
      createdAt: new Date(row.created_at),
      updatedAt: new Date(row.updated_at),
    };
  }
}
