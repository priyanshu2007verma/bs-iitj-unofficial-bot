import type pg from 'pg';
import { getDatabasePool } from '../database/pool.js';
import type {
  ProxyAppeal,
  ProxyAppealStatus,
  ProxyGuildConfig,
  ProxyMemberStats,
  ProxyRequest,
  ProxyRequestStatus,
} from './types.js';

interface RawConfigRow {
  guild_id: string;
  board_channel_id: string | null;
  appeal_channel_id: string | null;
  daily_request_limit: number;
  daily_claim_limit: number;
  no_show_penalty: number;
  completed_reward: number;
  updated_at: string | Date;
}

interface RawRequestRow {
  id: string | number;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  requester_id: string;
  proxy_user_id: string | null;
  course: string;
  slot_label: string;
  scheduled_for: string | null;
  note: string | null;
  status: ProxyRequestStatus;
  created_at: string | Date;
  resolved_at: string | Date | null;
}

interface RawStatsRow {
  guild_id: string;
  user_id: string;
  reliability_score: number;
  completed_count: number;
  no_show_count: number;
  requests_count: number;
  updated_at: string | Date;
}

interface RawAppealRow {
  id: string | number;
  guild_id: string;
  request_id: string | number;
  appellant_id: string;
  reason: string;
  proof_url: string | null;
  status: ProxyAppealStatus;
  reviewed_by: string | null;
  review_note: string | null;
  created_at: string | Date;
  reviewed_at: string | Date | null;
}

function mapConfig(row: RawConfigRow): ProxyGuildConfig {
  return {
    guildId: row.guild_id,
    boardChannelId: row.board_channel_id,
    appealChannelId: row.appeal_channel_id,
    dailyRequestLimit: row.daily_request_limit,
    dailyClaimLimit: row.daily_claim_limit,
    noShowPenalty: row.no_show_penalty,
    completedReward: row.completed_reward,
    updatedAt: new Date(row.updated_at),
  };
}

function mapRequest(row: RawRequestRow): ProxyRequest {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    requesterId: row.requester_id,
    proxyUserId: row.proxy_user_id,
    course: row.course,
    slotLabel: row.slot_label,
    scheduledFor: row.scheduled_for,
    note: row.note,
    status: row.status,
    createdAt: new Date(row.created_at),
    resolvedAt: row.resolved_at ? new Date(row.resolved_at) : null,
  };
}

function mapStats(row: RawStatsRow): ProxyMemberStats {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    reliabilityScore: row.reliability_score,
    completedCount: row.completed_count,
    noShowCount: row.no_show_count,
    requestsCount: row.requests_count,
    updatedAt: new Date(row.updated_at),
  };
}

function mapAppeal(row: RawAppealRow): ProxyAppeal {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    requestId: Number(row.request_id),
    appellantId: row.appellant_id,
    reason: row.reason,
    proofUrl: row.proof_url,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewNote: row.review_note,
    createdAt: new Date(row.created_at),
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at) : null,
  };
}

export class ProxyRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  async ensureGuildRow(guildId: string, guildName = 'BS IITJ'): Promise<void> {
    await this.pool.query(
      `INSERT INTO guilds (id, name, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (id) DO NOTHING;`,
      [guildId, guildName],
    );
  }

  async getConfig(guildId: string): Promise<ProxyGuildConfig> {
    const res = await this.pool.query<RawConfigRow>(
      `SELECT * FROM proxy_guild_config WHERE guild_id = $1;`,
      [guildId],
    );
    if (res.rows[0]) {
      return mapConfig(res.rows[0]);
    }
    return {
      guildId,
      boardChannelId: null,
      appealChannelId: null,
      dailyRequestLimit: 3,
      dailyClaimLimit: 5,
      noShowPenalty: 25,
      completedReward: 5,
      updatedAt: new Date(),
    };
  }

  async upsertConfig(
    input: {
      guildId: string;
      boardChannelId?: string | null;
      appealChannelId?: string | null;
      dailyRequestLimit?: number;
      dailyClaimLimit?: number;
      noShowPenalty?: number;
      completedReward?: number;
    },
    guildName?: string,
  ): Promise<ProxyGuildConfig> {
    await this.ensureGuildRow(input.guildId, guildName);
    const current = await this.getConfig(input.guildId);
    const res = await this.pool.query<RawConfigRow>(
      `INSERT INTO proxy_guild_config (
         guild_id, board_channel_id, appeal_channel_id,
         daily_request_limit, daily_claim_limit, no_show_penalty, completed_reward, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (guild_id) DO UPDATE SET
         board_channel_id = EXCLUDED.board_channel_id,
         appeal_channel_id = EXCLUDED.appeal_channel_id,
         daily_request_limit = EXCLUDED.daily_request_limit,
         daily_claim_limit = EXCLUDED.daily_claim_limit,
         no_show_penalty = EXCLUDED.no_show_penalty,
         completed_reward = EXCLUDED.completed_reward,
         updated_at = NOW()
       RETURNING *;`,
      [
        input.guildId,
        input.boardChannelId !== undefined ? input.boardChannelId : current.boardChannelId,
        input.appealChannelId !== undefined ? input.appealChannelId : current.appealChannelId,
        input.dailyRequestLimit ?? current.dailyRequestLimit,
        input.dailyClaimLimit ?? current.dailyClaimLimit,
        input.noShowPenalty ?? current.noShowPenalty,
        input.completedReward ?? current.completedReward,
      ],
    );
    return mapConfig(res.rows[0]!);
  }

  async countTodayRequestsByUser(guildId: string, userId: string): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM proxy_requests
       WHERE guild_id = $1
         AND requester_id = $2
         AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
         AND status <> 'cancelled';`,
      [guildId, userId],
    );
    return Number.parseInt(res.rows[0]?.count ?? '0', 10);
  }

  async countTodayClaimsByUser(guildId: string, userId: string): Promise<number> {
    const res = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM proxy_requests
       WHERE guild_id = $1
         AND proxy_user_id = $2
         AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date
         AND status IN ('claimed', 'completed', 'no_show');`,
      [guildId, userId],
    );
    return Number.parseInt(res.rows[0]?.count ?? '0', 10);
  }

  async createRequest(
    input: {
      guildId: string;
      channelId: string;
      requesterId: string;
      course: string;
      slotLabel: string;
      scheduledFor?: string | null;
      note?: string | null;
    },
    guildName?: string,
  ): Promise<ProxyRequest> {
    await this.ensureGuildRow(input.guildId, guildName);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<RawRequestRow>(
        `INSERT INTO proxy_requests (
           guild_id, channel_id, requester_id, course, slot_label, scheduled_for, note, status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'open')
         RETURNING *;`,
        [
          input.guildId,
          input.channelId,
          input.requesterId,
          input.course,
          input.slotLabel,
          input.scheduledFor ?? null,
          input.note ?? null,
        ],
      );
      await client.query(
        `INSERT INTO proxy_member_stats (guild_id, user_id, requests_count, updated_at)
         VALUES ($1, $2, 1, NOW())
         ON CONFLICT (guild_id, user_id) DO UPDATE SET
           requests_count = proxy_member_stats.requests_count + 1,
           updated_at = NOW();`,
        [input.guildId, input.requesterId],
      );
      await client.query('COMMIT');
      return mapRequest(res.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async attachRequestMessage(requestId: number, messageId: string): Promise<void> {
    await this.pool.query(
      `UPDATE proxy_requests SET message_id = $2 WHERE id = $1;`,
      [requestId, messageId],
    );
  }

  async getRequestById(guildId: string, requestId: number): Promise<ProxyRequest | null> {
    const res = await this.pool.query<RawRequestRow>(
      `SELECT * FROM proxy_requests WHERE guild_id = $1 AND id = $2;`,
      [guildId, requestId],
    );
    return res.rows[0] ? mapRequest(res.rows[0]) : null;
  }

  async claimRequestAtomic(
    guildId: string,
    requestId: number,
    claimerId: string,
  ): Promise<ProxyRequest> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<RawRequestRow>(
        `SELECT * FROM proxy_requests WHERE guild_id = $1 AND id = $2 FOR UPDATE;`,
        [guildId, requestId],
      );
      const row = lockRes.rows[0];
      if (!row) {
        throw new Error(`Proxy request #${requestId} not found.`);
      }
      if (row.requester_id === claimerId) {
        throw new Error('You cannot claim your own proxy request.');
      }
      if (row.status !== 'open') {
        throw new Error(`Proxy request #${requestId} is already ${row.status}.`);
      }

      const updRes = await client.query<RawRequestRow>(
        `UPDATE proxy_requests
         SET proxy_user_id = $3, status = 'claimed'
         WHERE guild_id = $1 AND id = $2
         RETURNING *;`,
        [guildId, requestId, claimerId],
      );
      await client.query('COMMIT');
      return mapRequest(updRes.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async resolveRequestWithStats(params: {
    guildId: string;
    requestId: number;
    newStatus: 'completed' | 'no_show' | 'cancelled';
    completedReward: number;
    noShowPenalty: number;
  }): Promise<ProxyRequest> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<RawRequestRow>(
        `SELECT * FROM proxy_requests WHERE guild_id = $1 AND id = $2 FOR UPDATE;`,
        [params.guildId, params.requestId],
      );
      const row = lockRes.rows[0];
      if (!row) {
        throw new Error(`Proxy request #${params.requestId} not found.`);
      }

      if (params.newStatus === 'cancelled') {
        if (row.status !== 'open' && row.status !== 'claimed') {
          throw new Error(`Cannot cancel a request that is already ${row.status}.`);
        }
      } else {
        if (row.status !== 'claimed' || !row.proxy_user_id) {
          throw new Error(
            `Request #${params.requestId} must be claimed before marking ${params.newStatus}.`,
          );
        }
      }

      const updRes = await client.query<RawRequestRow>(
        `UPDATE proxy_requests
         SET status = $3, resolved_at = NOW()
         WHERE guild_id = $1 AND id = $2
         RETURNING *;`,
        [params.guildId, params.requestId, params.newStatus],
      );

      if (row.proxy_user_id && params.newStatus === 'completed') {
        await client.query(
          `INSERT INTO proxy_member_stats (guild_id, user_id, reliability_score, completed_count, updated_at)
           VALUES ($1, $2, LEAST(100, 100 + $3), 1, NOW())
           ON CONFLICT (guild_id, user_id) DO UPDATE SET
             reliability_score = LEAST(100, proxy_member_stats.reliability_score + $3),
             completed_count = proxy_member_stats.completed_count + 1,
             updated_at = NOW();`,
          [params.guildId, row.proxy_user_id, params.completedReward],
        );
      } else if (row.proxy_user_id && params.newStatus === 'no_show') {
        await client.query(
          `INSERT INTO proxy_member_stats (guild_id, user_id, reliability_score, no_show_count, updated_at)
           VALUES ($1, $2, GREATEST(0, 100 - $3), 1, NOW())
           ON CONFLICT (guild_id, user_id) DO UPDATE SET
             reliability_score = GREATEST(0, proxy_member_stats.reliability_score - $3),
             no_show_count = proxy_member_stats.no_show_count + 1,
             updated_at = NOW();`,
          [params.guildId, row.proxy_user_id, params.noShowPenalty],
        );
      }

      await client.query('COMMIT');
      return mapRequest(updRes.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async getMemberStats(guildId: string, userId: string): Promise<ProxyMemberStats> {
    const res = await this.pool.query<RawStatsRow>(
      `SELECT * FROM proxy_member_stats WHERE guild_id = $1 AND user_id = $2;`,
      [guildId, userId],
    );
    if (res.rows[0]) {
      return mapStats(res.rows[0]);
    }
    return {
      guildId,
      userId,
      reliabilityScore: 100,
      completedCount: 0,
      noShowCount: 0,
      requestsCount: 0,
      updatedAt: new Date(),
    };
  }

  async listStats(guildId: string, limit = 50): Promise<ProxyMemberStats[]> {
    const res = await this.pool.query<RawStatsRow>(
      `SELECT * FROM proxy_member_stats
       WHERE guild_id = $1
       ORDER BY reliability_score DESC, completed_count DESC
       LIMIT $2;`,
      [guildId, limit],
    );
    return res.rows.map(mapStats);
  }

  async listRequests(guildId: string, limit = 50): Promise<ProxyRequest[]> {
    const res = await this.pool.query<RawRequestRow>(
      `SELECT * FROM proxy_requests
       WHERE guild_id = $1
       ORDER BY created_at DESC
       LIMIT $2;`,
      [guildId, limit],
    );
    return res.rows.map(mapRequest);
  }

  async createAppeal(input: {
    guildId: string;
    requestId: number;
    appellantId: string;
    reason: string;
    proofUrl?: string | null;
  }): Promise<ProxyAppeal> {
    const res = await this.pool.query<RawAppealRow>(
      `INSERT INTO proxy_appeals (guild_id, request_id, appellant_id, reason, proof_url, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')
       RETURNING *;`,
      [input.guildId, input.requestId, input.appellantId, input.reason, input.proofUrl ?? null],
    );
    return mapAppeal(res.rows[0]!);
  }

  async getAppealById(guildId: string, appealId: number): Promise<ProxyAppeal | null> {
    const res = await this.pool.query<RawAppealRow>(
      `SELECT * FROM proxy_appeals WHERE guild_id = $1 AND id = $2;`,
      [guildId, appealId],
    );
    return res.rows[0] ? mapAppeal(res.rows[0]) : null;
  }

  async getAppealByRequestId(guildId: string, requestId: number): Promise<ProxyAppeal | null> {
    const res = await this.pool.query<RawAppealRow>(
      `SELECT * FROM proxy_appeals WHERE guild_id = $1 AND request_id = $2;`,
      [guildId, requestId],
    );
    return res.rows[0] ? mapAppeal(res.rows[0]) : null;
  }

  async listAppeals(guildId: string, limit = 50): Promise<ProxyAppeal[]> {
    const res = await this.pool.query<RawAppealRow>(
      `SELECT * FROM proxy_appeals
       WHERE guild_id = $1
       ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC
       LIMIT $2;`,
      [guildId, limit],
    );
    return res.rows.map(mapAppeal);
  }

  async resolveAppealWithRestoration(params: {
    guildId: string;
    appealId: number;
    decision: 'approved' | 'rejected';
    reviewerId: string;
    reviewNote?: string | null;
    noShowPenalty: number;
  }): Promise<ProxyAppeal> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const lockRes = await client.query<RawAppealRow>(
        `SELECT * FROM proxy_appeals WHERE guild_id = $1 AND id = $2 FOR UPDATE;`,
        [params.guildId, params.appealId],
      );
      const appeal = lockRes.rows[0];
      if (!appeal) {
        throw new Error(`Appeal #${params.appealId} not found.`);
      }
      if (appeal.status !== 'pending') {
        throw new Error(`Appeal #${params.appealId} has already been ${appeal.status}.`);
      }

      const updRes = await client.query<RawAppealRow>(
        `UPDATE proxy_appeals
         SET status = $3, reviewed_by = $4, review_note = $5, reviewed_at = NOW()
         WHERE guild_id = $1 AND id = $2
         RETURNING *;`,
        [
          params.guildId,
          params.appealId,
          params.decision,
          params.reviewerId,
          params.reviewNote ?? null,
        ],
      );

      if (params.decision === 'approved') {
        await client.query(
          `INSERT INTO proxy_member_stats (guild_id, user_id, reliability_score, no_show_count, updated_at)
           VALUES ($1, $2, 100, 0, NOW())
           ON CONFLICT (guild_id, user_id) DO UPDATE SET
             reliability_score = LEAST(100, proxy_member_stats.reliability_score + $3),
             no_show_count = GREATEST(0, proxy_member_stats.no_show_count - 1),
             updated_at = NOW();`,
          [params.guildId, appeal.appellant_id, params.noShowPenalty],
        );
      }

      await client.query('COMMIT');
      return mapAppeal(updRes.rows[0]!);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}
