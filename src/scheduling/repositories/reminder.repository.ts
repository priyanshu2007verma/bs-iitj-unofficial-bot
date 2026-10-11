import { Pool, PoolClient } from 'pg';
import { ReminderJobWithDetails } from '../types.js';

export class ReminderRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Creates reminder jobs for an occurrence based on lead times.
   * Uses ON CONFLICT DO NOTHING to guarantee idempotency.
   */
  async createReminderJobsForOccurrence(
    occurrence: {
      guild_id: string;
      event_id: string;
      occurrence_id: string;
      start_time: Date;
      lead_time_minutes: number[];
    },
    client?: PoolClient,
  ): Promise<number> {
    const executor = client || this.pool;
    let insertedCount = 0;

    for (const leadTime of occurrence.lead_time_minutes) {
      const scheduledFor = new Date(occurrence.start_time.getTime() - leadTime * 60 * 1000);

      const query = `
        INSERT INTO reminder_jobs (
          guild_id,
          event_id,
          occurrence_id,
          lead_time_minutes,
          scheduled_for,
          status,
          channel_delivery_status
        )
        VALUES ($1, $2, $3, $4, $5, 'pending', 'pending')
        ON CONFLICT (occurrence_id, lead_time_minutes) DO NOTHING
        RETURNING id;
      `;
      const res = await executor.query(query, [
        occurrence.guild_id,
        occurrence.event_id,
        occurrence.occurrence_id,
        leadTime,
        scheduledFor,
      ]);
      if ((res.rowCount ?? 0) > 0) {
        insertedCount++;
      }
    }

    return insertedCount;
  }

  /**
   * Atomically claims pending jobs due for processing using FOR UPDATE SKIP LOCKED.
   * Transitions their status to 'processing' and sets locked_at within the transaction.
   */
  async claimDueJobs(batchSize: number = 10): Promise<ReminderJobWithDetails[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const selectSql = `
        SELECT 
          j.*,
          e.title as event_title,
          e.event_type as event_type,
          s.code as subject_code,
          s.name as subject_name,
          o.start_time as occurrence_start_time,
          o.end_time as occurrence_end_time,
          COALESCE(o.location, e.location) as occurrence_location,
          COALESCE(o.meet_url, e.meet_url) as occurrence_meet_url,
          o.status as occurrence_status
        FROM reminder_jobs j
        JOIN event_occurrences o ON o.id = j.occurrence_id
        JOIN academic_events e ON e.id = j.event_id
        LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
        WHERE j.status = 'pending'
          AND j.scheduled_for <= NOW()
          AND e.is_active = TRUE
          AND o.status != 'cancelled'
        ORDER BY j.scheduled_for ASC
        LIMIT $1
        FOR UPDATE OF j SKIP LOCKED;
      `;

      const res = await client.query(selectSql, [batchSize]);
      if (res.rowCount === 0) {
        await client.query('COMMIT');
        return [];
      }

      const jobIds = res.rows.map((r) => r.id);
      await client.query(
        `
        UPDATE reminder_jobs
        SET status = 'processing', locked_at = NOW(), attempts = attempts + 1, updated_at = NOW()
        WHERE id = ANY($1::uuid[]);
        `,
        [jobIds],
      );

      await client.query('COMMIT');

      return res.rows.map((row) => ({
        id: row.id,
        guild_id: row.guild_id,
        event_id: row.event_id,
        occurrence_id: row.occurrence_id,
        lead_time_minutes: row.lead_time_minutes,
        scheduled_for: new Date(row.scheduled_for),
        status: 'processing',
        attempts: row.attempts + 1,
        max_attempts: row.max_attempts,
        channel_delivery_status: row.channel_delivery_status,
        channel_message_id: row.channel_message_id ?? null,
        error_message: row.error_message ?? null,
        locked_at: new Date(),
        processed_at: row.processed_at ? new Date(row.processed_at) : null,
        created_at: new Date(row.created_at),
        updated_at: new Date(),
        event_title: row.event_title,
        event_type: row.event_type,
        subject_code: row.subject_code ?? null,
        subject_name: row.subject_name ?? null,
        occurrence_start_time: new Date(row.occurrence_start_time),
        occurrence_end_time: new Date(row.occurrence_end_time),
        occurrence_location: row.occurrence_location ?? null,
        occurrence_meet_url: row.occurrence_meet_url ?? null,
        occurrence_status: row.occurrence_status,
      }));
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Recovers stale jobs stuck in 'processing' state (e.g. if bot crashed mid-processing).
   */
  async recoverStaleJobs(staleThresholdMinutes: number = 5): Promise<number> {
    const query = `
      UPDATE reminder_jobs
      SET status = CASE 
            WHEN attempts >= max_attempts THEN 'failed'
            ELSE 'pending'
          END,
          locked_at = NULL,
          error_message = 'Recovered from stale locked state',
          updated_at = NOW()
      WHERE status = 'processing'
        AND locked_at < NOW() - ($1 || ' minutes')::interval;
    `;
    const res = await this.pool.query(query, [staleThresholdMinutes]);
    return res.rowCount ?? 0;
  }

  /**
   * Marks a job as completed or failed after processing.
   */
  async finalizeJob(
    jobId: string,
    result: {
      status: 'completed' | 'failed';
      channelDeliveryStatus: 'delivered' | 'skipped' | 'failed';
      channelMessageId?: string | null;
      errorMessage?: string | null;
    },
  ): Promise<void> {
    const query = `
      UPDATE reminder_jobs
      SET status = $1,
          channel_delivery_status = $2,
          channel_message_id = $3,
          error_message = $4,
          processed_at = NOW(),
          locked_at = NULL,
          updated_at = NOW()
      WHERE id = $5;
    `;
    await this.pool.query(query, [
      result.status,
      result.channelDeliveryStatus,
      result.channelMessageId ?? null,
      result.errorMessage ?? null,
      jobId,
    ]);
  }

  /**
   * Records a member DM delivery attempt.
   */
  async recordMemberDmDelivery(delivery: {
    job_id: string;
    guild_id: string;
    user_id: string;
    status: 'delivered' | 'failed' | 'opted_out';
    error_message?: string | null;
  }): Promise<void> {
    const query = `
      INSERT INTO reminder_dm_deliveries (
        job_id,
        guild_id,
        user_id,
        status,
        delivered_at,
        error_message
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        CASE WHEN $4 = 'delivered' THEN NOW() ELSE NULL END,
        $5
      )
      ON CONFLICT (job_id, user_id)
      DO UPDATE SET
        status = EXCLUDED.status,
        delivered_at = EXCLUDED.delivered_at,
        error_message = EXCLUDED.error_message,
        attempts = reminder_dm_deliveries.attempts + 1;
    `;
    await this.pool.query(query, [
      delivery.job_id,
      delivery.guild_id,
      delivery.user_id,
      delivery.status,
      delivery.error_message ?? null,
    ]);
  }

  /**
   * Gets or sets member notification preference.
   */
  async getMemberPreference(guildId: string, userId: string): Promise<boolean> {
    const query = `
      SELECT dms_enabled
      FROM member_notification_preferences
      WHERE guild_id = $1 AND user_id = $2;
    `;
    const res = await this.pool.query(query, [guildId, userId]);
    if (res.rowCount === 0) {
      return true; // Default is true (opted in)
    }
    return Boolean(res.rows[0].dms_enabled);
  }

  async setMemberPreference(guildId: string, userId: string, dmsEnabled: boolean): Promise<void> {
    const query = `
      INSERT INTO member_notification_preferences (guild_id, user_id, dms_enabled)
      VALUES ($1, $2, $3)
      ON CONFLICT (guild_id, user_id)
      DO UPDATE SET dms_enabled = EXCLUDED.dms_enabled, updated_at = NOW();
    `;
    await this.pool.query(query, [guildId, userId, dmsEnabled]);
  }

  /**
   * Gets delivery statistics for a guild (for staff /schedule-status).
   */
  async getDeliveryStats(guildId: string): Promise<{
    pendingJobs: number;
    completedJobs: number;
    failedJobs: number;
    deliveredDms: number;
    failedDms: number;
  }> {
    const jobStatsQuery = `
      SELECT 
        COUNT(*) FILTER (WHERE status = 'pending') as pending_count,
        COUNT(*) FILTER (WHERE status = 'completed') as completed_count,
        COUNT(*) FILTER (WHERE status = 'failed') as failed_count
      FROM reminder_jobs
      WHERE guild_id = $1;
    `;
    const dmStatsQuery = `
      SELECT 
        COUNT(*) FILTER (WHERE status = 'delivered') as delivered_count,
        COUNT(*) FILTER (WHERE status = 'failed') as failed_count
      FROM reminder_dm_deliveries
      WHERE guild_id = $1;
    `;

    const [jobsRes, dmsRes] = await Promise.all([
      this.pool.query(jobStatsQuery, [guildId]),
      this.pool.query(dmStatsQuery, [guildId]),
    ]);

    return {
      pendingJobs: Number(jobsRes.rows[0]?.pending_count ?? 0),
      completedJobs: Number(jobsRes.rows[0]?.completed_count ?? 0),
      failedJobs: Number(jobsRes.rows[0]?.failed_count ?? 0),
      deliveredDms: Number(dmsRes.rows[0]?.delivered_count ?? 0),
      failedDms: Number(dmsRes.rows[0]?.failed_count ?? 0),
    };
  }
}
