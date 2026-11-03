import type pg from 'pg';
import { getPool } from '../../database/pool.js';
import type {
  CreatePunishmentInput,
  PunishmentAuditAction,
  PunishmentStatus,
  VoicePunishmentRecord,
} from '../types.js';

interface RawPunishmentRow {
  id: string;
  guild_id: string;
  target_user_id: string;
  initiating_owner_id: string;
  ordered_channel_ids: unknown;
  current_channel_index: number;
  channel_interval_seconds: number;
  remaining_channel_seconds: number;
  current_channel_start_timestamp: Date;
  overall_duration_seconds: number;
  overall_deadline_at: Date;
  status: PunishmentStatus;
  cancellation_reason: string | null;
  execution_owner: string | null;
  lease_expires_at: Date | string | null;
  created_at: Date;
  updated_at: Date;
}

function mapRow(row: RawPunishmentRow): VoicePunishmentRecord {
  let channels: string[] = [];
  if (Array.isArray(row.ordered_channel_ids)) {
    channels = row.ordered_channel_ids as string[];
  } else if (typeof row.ordered_channel_ids === 'string') {
    try {
      channels = JSON.parse(row.ordered_channel_ids);
    } catch {
      channels = [];
    }
  }

  return {
    id: row.id,
    guildId: row.guild_id,
    targetUserId: row.target_user_id,
    initiatingOwnerId: row.initiating_owner_id,
    orderedChannelIds: channels,
    currentChannelIndex: row.current_channel_index,
    channelIntervalSeconds: row.channel_interval_seconds,
    remainingChannelSeconds: row.remaining_channel_seconds,
    currentChannelStartTimestamp: new Date(row.current_channel_start_timestamp),
    overallDurationSeconds: row.overall_duration_seconds,
    overallDeadlineAt: new Date(row.overall_deadline_at),
    status: row.status,
    cancellationReason: row.cancellation_reason,
    executionOwner: row.execution_owner ?? null,
    leaseExpiresAt: row.lease_expires_at ? new Date(row.lease_expires_at) : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export class PunishmentRepository {
  constructor(private readonly pool: pg.Pool = getPool()) {}

  /**
   * Returns the underlying connection pool for dedicated connection checkouts.
   */
  getPool(): pg.Pool {
    return this.pool;
  }

  /**
   * Acquires a dedicated PostgreSQL PoolClient from the connection pool.
   * Callers MUST call client.release() when finished.
   */
  async checkoutClient(): Promise<pg.PoolClient> {
    return this.pool.connect();
  }

  /**
   * Attempts to acquire a PostgreSQL session-level advisory lock on a dedicated client.
   * Derives a deterministic 64-bit integer from the md5 hash of the lock key.
   */
  async tryAdvisoryLock(client: pg.PoolClient, lockKey: string): Promise<boolean> {
    const res = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint) AS acquired;`,
      [lockKey],
    );
    return Boolean(res.rows[0]?.acquired);
  }

  /**
   * Releases a PostgreSQL session-level advisory lock on a dedicated client.
   */
  async unlockAdvisoryLock(client: pg.PoolClient, lockKey: string): Promise<boolean> {
    const res = await client.query<{ unlocked: boolean }>(
      `SELECT pg_advisory_unlock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint) AS unlocked;`,
      [lockKey],
    );
    return Boolean(res.rows[0]?.unlocked);
  }

  /**
   * Atomically acquires an execution lease for a punishment.
   * Succeeds only if no active lease exists, or previous lease expired, or current worker already owns it.
   */
  async acquireExecutionLease(
    id: string,
    workerToken: string,
    ttlSeconds = 45,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET execution_owner = $1,
          lease_expires_at = NOW() + ($2 || ' seconds')::INTERVAL,
          updated_at = NOW()
      WHERE id = $3
        AND status IN ('active', 'paused')
        AND (lease_expires_at IS NULL OR lease_expires_at < NOW() OR execution_owner = $1);
    `;
    const res = await db.query(query, [workerToken, ttlSeconds, id]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Releases an execution lease held by a worker.
   */
  async releaseExecutionLease(
    id: string,
    workerToken: string,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET execution_owner = NULL,
          lease_expires_at = NULL,
          updated_at = NOW()
      WHERE id = $1 AND execution_owner = $2;
    `;
    const res = await db.query(query, [id, workerToken]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Atomically renews an execution lease for a punishment.
   * Succeeds only if the caller still owns an unexpired lease.
   */
  async renewExecutionLease(
    id: string,
    workerToken: string,
    ttlSeconds = 45,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET lease_expires_at = NOW() + ($1 || ' seconds')::INTERVAL,
          updated_at = NOW()
      WHERE id = $2
        AND execution_owner = $3
        AND lease_expires_at >= NOW();
    `;
    const res = await db.query(query, [ttlSeconds, id, workerToken]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Creates a new voice rotation punishment record.
   * Throws if an active or paused punishment already exists for this guild & target.
   */
  async createPunishment(
    input: CreatePunishmentInput,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord> {
    const query = `
      INSERT INTO voice_channel_punishments (
        guild_id,
        target_user_id,
        initiating_owner_id,
        ordered_channel_ids,
        channel_interval_seconds,
        remaining_channel_seconds,
        overall_duration_seconds,
        overall_deadline_at,
        status,
        current_channel_start_timestamp,
        execution_owner,
        lease_expires_at
      ) VALUES (
        $1, $2, $3, $4::jsonb, $5, $5, $6, $7, 'active', NOW(),
        $8,
        CASE WHEN $8::text IS NOT NULL THEN NOW() + (($9::integer || ' seconds')::INTERVAL) ELSE NULL END
      )
      RETURNING *;
    `;

    const res = await db.query<RawPunishmentRow>(query, [
      input.guildId,
      input.targetUserId,
      input.initiatingOwnerId,
      JSON.stringify(input.orderedChannelIds),
      input.channelIntervalSeconds,
      input.overallDurationSeconds,
      input.overallDeadlineAt.toISOString(),
      input.executionOwner ?? null,
      input.leaseTtlSeconds ?? 45,
    ]);

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert voice punishment record');
    }
    return mapRow(row);
  }

  /**
   * Retrieves the currently active or paused punishment for a member in a guild.
   */
  async getActiveOrPausedPunishment(
    guildId: string,
    targetUserId: string,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord | null> {
    const query = `
      SELECT *
      FROM voice_channel_punishments
      WHERE guild_id = $1
        AND target_user_id = $2
        AND status IN ('active', 'paused')
      LIMIT 1;
    `;

    const res = await db.query<RawPunishmentRow>(query, [guildId, targetUserId]);
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  /**
   * Retrieves a punishment by ID.
   */
  async getPunishmentById(
    id: string,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord | null> {
    const query = `SELECT * FROM voice_channel_punishments WHERE id = $1 LIMIT 1;`;
    const res = await db.query<RawPunishmentRow>(query, [id]);
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  /**
   * Lists punishments for a guild, optionally filtered by status.
   */
  async listPunishmentsByGuild(
    guildId: string,
    statuses?: PunishmentStatus[],
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord[]> {
    let query = `SELECT * FROM voice_channel_punishments WHERE guild_id = $1`;
    const params: unknown[] = [guildId];

    if (statuses && statuses.length > 0) {
      query += ` AND status = ANY($2::text[])`;
      params.push(statuses);
    }

    query += ` ORDER BY created_at DESC;`;

    const res = await db.query<RawPunishmentRow>(query, params);
    return res.rows.map(mapRow);
  }

  /**
   * Lists all currently active or paused punishments across all guilds for startup recovery.
   */
  async listAllActiveOrPaused(
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord[]> {
    const query = `
      SELECT *
      FROM voice_channel_punishments
      WHERE status IN ('active', 'paused')
      ORDER BY created_at ASC;
    `;

    const res = await db.query<RawPunishmentRow>(query);
    return res.rows.map(mapRow);
  }

  /**
   * Lists all currently active punishments across all guilds for scheduler reconciliation.
   */
  async listActivePunishments(
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord[]> {
    const query = `
      SELECT *
      FROM voice_channel_punishments
      WHERE status = 'active'
      ORDER BY created_at ASC;
    `;

    const res = await db.query<RawPunishmentRow>(query);
    return res.rows.map(mapRow);
  }

  /**
   * Lists all paused punishments whose overall deadline has expired.
   */
  async listExpiredPausedPunishments(
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<VoicePunishmentRecord[]> {
    const query = `
      SELECT *
      FROM voice_channel_punishments
      WHERE status = 'paused'
        AND overall_deadline_at <= NOW()
      ORDER BY overall_deadline_at ASC;
    `;

    const res = await db.query<RawPunishmentRow>(query);
    return res.rows.map(mapRow);
  }

  /**
   * Updates progress to the next channel step using atomic Compare-And-Swap (CAS).
   * Verifies status = 'active', current_channel_index = expectedCurrentIndex,
   * and workerToken ownership to reject stale workers.
   * Atomically preserves execution_owner and extends lease_expires_at for the next dwell period.
   */
  async updateProgressCAS(
    id: string,
    expectedCurrentIndex: number,
    nextIndex: number,
    intervalSeconds: number,
    startTimestamp: Date,
    workerToken: string,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET current_channel_index = $1,
          remaining_channel_seconds = $2,
          current_channel_start_timestamp = $3,
          execution_owner = $6,
          lease_expires_at = NOW() + '45 seconds'::INTERVAL,
          updated_at = NOW()
      WHERE id = $4
        AND status = 'active'
        AND current_channel_index = $5
        AND execution_owner = $6
        AND lease_expires_at >= NOW();
    `;

    const res = await db.query(query, [
      nextIndex,
      intervalSeconds,
      startTimestamp.toISOString(),
      id,
      expectedCurrentIndex,
      workerToken,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Backward-compatible progress update.
   */
  async updateProgress(
    id: string,
    nextIndex: number,
    intervalSeconds: number,
    startTimestamp: Date,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET current_channel_index = $1,
          remaining_channel_seconds = $2,
          current_channel_start_timestamp = $3,
          updated_at = NOW()
      WHERE id = $4 AND status = 'active';
    `;

    const res = await db.query(query, [
      nextIndex,
      intervalSeconds,
      startTimestamp.toISOString(),
      id,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Pauses an active punishment and persists remaining seconds in the current step.
   * Clears execution lease ownership.
   */
  async pausePunishment(
    id: string,
    remainingSeconds: number,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET status = 'paused',
          remaining_channel_seconds = $1,
          execution_owner = NULL,
          lease_expires_at = NULL,
          updated_at = NOW()
      WHERE id = $2 AND status = 'active';
    `;

    const res = await db.query(query, [remainingSeconds, id]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Resumes a paused punishment and sets the new step start timestamp.
   */
  async resumePunishment(
    id: string,
    startTimestamp: Date,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET status = 'active',
          current_channel_start_timestamp = $1,
          updated_at = NOW()
      WHERE id = $2 AND status = 'paused';
    `;

    const res = await db.query(query, [
      startTimestamp.toISOString(),
      id,
    ]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Marks a punishment as completed.
   */
  async completePunishment(
    id: string,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET status = 'completed',
          execution_owner = NULL,
          lease_expires_at = NULL,
          updated_at = NOW()
      WHERE id = $1 AND status IN ('active', 'paused');
    `;

    const res = await db.query(query, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Cancels a punishment with a reason.
   */
  async cancelPunishment(
    id: string,
    reason: string,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<boolean> {
    const query = `
      UPDATE voice_channel_punishments
      SET status = 'cancelled',
          cancellation_reason = $1,
          execution_owner = NULL,
          lease_expires_at = NULL,
          updated_at = NOW()
      WHERE id = $2 AND status IN ('active', 'paused');
    `;

    const res = await db.query(query, [reason, id]);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Records an audit log entry for punishment lifecycle transitions.
   */
  async recordAuditLog(
    punishmentId: string,
    guildId: string,
    targetUserId: string,
    actorId: string,
    action: PunishmentAuditAction,
    details?: Record<string, unknown>,
    db: pg.PoolClient | pg.Pool = this.pool,
  ): Promise<void> {
    const query = `
      INSERT INTO voice_channel_punishment_audit_logs (
        punishment_id,
        guild_id,
        target_user_id,
        actor_id,
        action,
        details
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb);
    `;

    await db.query(query, [
      punishmentId,
      guildId,
      targetUserId,
      actorId,
      action,
      details ? JSON.stringify(details) : null,
    ]);
  }
}
