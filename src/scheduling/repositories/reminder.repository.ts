import { Pool, PoolClient } from 'pg';
import { logger } from '../../shared/logger.js';
import { ReminderJobWithDetails } from '../types.js';

export class ReminderRepository {
  constructor(private readonly pool: Pool) {}

  /**
   * Creates reminder jobs for an occurrence based on lead times.
   * Uses ON CONFLICT DO NOTHING to guarantee idempotency.
   * Missed-reminder policy: Only schedules reminders whose calculated scheduled_for time
   * is in the future (scheduled_for > NOW() in PostgreSQL), preventing bursts of stale reminders.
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
        SELECT $1, $2, $3, $4, $5, 'pending', 'pending'
        WHERE $5 > NOW()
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
   * Cancels pending reminder jobs whose academic occurrence has already started or passed.
   * This prevents overdue pre-event reminders from becoming stale spam after prolonged downtime.
   */
  async cancelOverduePendingJobs(client?: PoolClient): Promise<number> {
    const executor = client || this.pool;
    const res = await executor.query(
      `
      UPDATE reminder_jobs j
      SET status = 'cancelled',
          channel_delivery_status = 'cancelled',
          error_message = 'Occurrence start time passed before delivery (stale during downtime)',
          updated_at = NOW()
      FROM event_occurrences o
      WHERE j.occurrence_id = o.id
        AND j.status = 'pending'
        AND j.scheduled_for <= NOW()
        AND o.start_time <= NOW();
      `,
    );
    return res.rowCount ?? 0;
  }

  /**
   * Atomically claims pending jobs due for processing using FOR UPDATE SKIP LOCKED.
   * Checks scheduled_for <= NOW(), (retry_after IS NULL OR retry_after <= NOW()),
   * and crucially verifies o.start_time > NOW() to ensure only upcoming events are delivered.
   * Transitions their status to 'processing' and sets locked_at within the transaction.
   */
  async claimDueJobs(batchSize: number = 10): Promise<ReminderJobWithDetails[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Reconcile and suppress any overdue pending jobs within transaction
      await this.cancelOverduePendingJobs(client);

      const selectSql = `
        SELECT 
          j.*,
          e.title as event_title,
          e.event_type as event_type,
          e.target_role_id as target_role_id,
          s.code as subject_code,
          s.name as subject_name,
          o.start_time as occurrence_start_time,
          o.end_time as occurrence_end_time,
          COALESCE(o.location, o.venue, e.location, e.venue) as occurrence_location,
          COALESCE(o.meet_url, e.meet_url) as occurrence_meet_url,
          o.status as occurrence_status
        FROM reminder_jobs j
        JOIN event_occurrences o ON o.id = j.occurrence_id
        JOIN academic_events e ON e.id = j.event_id
        LEFT JOIN subjects s ON s.id = e.subject_id AND s.guild_id = e.guild_id
        WHERE j.status = 'pending'
          AND j.scheduled_for <= NOW()
          AND (j.retry_after IS NULL OR j.retry_after <= NOW())
          AND e.is_active = TRUE
          AND o.status != 'cancelled'
          AND o.start_time > NOW()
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
        SET status = 'processing', locked_at = NOW(), last_attempt_at = NOW(), attempts = attempts + 1, updated_at = NOW()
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
        max_attempts: row.max_attempts ?? 3,
        channel_delivery_status: row.channel_delivery_status,
        channel_message_id: row.channel_message_id ?? row.channel_id ?? null,
        error_message: row.error_message ?? row.channel_delivery_error ?? null,
        locked_at: new Date(),
        processed_at: row.processed_at ? new Date(row.processed_at) : null,
        created_at: new Date(row.created_at),
        updated_at: new Date(),
        event_title: row.event_title,
        event_type: row.event_type,
        subject_code: row.subject_code ?? null,
        subject_name: row.subject_name ?? null,
        target_role_id: row.target_role_id ? String(row.target_role_id) : null,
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
   * Incorporates bounded retry backoff for recovered jobs.
   */
  async recoverStaleJobs(staleThresholdMinutes: number = 5): Promise<number> {
    const query = `
      UPDATE reminder_jobs
      SET status = CASE 
            WHEN attempts >= max_attempts THEN 'failed'
            ELSE 'pending'
          END,
          retry_after = CASE
            WHEN attempts < max_attempts THEN NOW() + ((POWER(2, LEAST(attempts, 4)) * 30) || ' seconds')::interval
            ELSE NULL
          END,
          locked_at = NULL,
          error_message = 'Recovered from stale locked state',
          updated_at = NOW()
      WHERE status = 'processing'
        AND (
          locked_at < NOW() - ($1 || ' minutes')::interval
          OR (locked_at IS NULL AND last_attempt_at < NOW() - ($1 || ' minutes')::interval)
        );
    `;
    const res = await this.pool.query(query, [staleThresholdMinutes]);
    return res.rowCount ?? 0;
  }

  /**
   * Marks a job as completed, failed, or rescheduled for retry with exponential backoff.
   */
  async finalizeJob(
    jobId: string,
    result: {
      status: 'completed' | 'failed' | 'pending';
      channelDeliveryStatus: 'delivered' | 'skipped' | 'failed';
      channelMessageId?: string | null;
      errorMessage?: string | null;
      retryBackoffSeconds?: number;
    },
  ): Promise<void> {
    const query = `
      UPDATE reminder_jobs
      SET status = $1,
          channel_delivery_status = $2,
          channel_message_id = COALESCE($3, channel_message_id),
          channel_attempts = CASE WHEN $2 IN ('delivered', 'failed') THEN channel_attempts + 1 ELSE channel_attempts END,
          channel_last_attempt_at = CASE WHEN $2 IN ('delivered', 'failed') THEN NOW() ELSE channel_last_attempt_at END,
          error_message = $4,
          retry_after = CASE 
            WHEN $1 = 'pending' AND $5::int IS NOT NULL THEN NOW() + ($5 || ' seconds')::interval 
            ELSE NULL 
          END,
          processed_at = CASE WHEN $1 IN ('completed', 'failed') THEN NOW() ELSE NULL END,
          locked_at = NULL,
          updated_at = NOW()
      WHERE id = $6;
    `;
    await this.pool.query(query, [
      result.status,
      result.channelDeliveryStatus,
      result.channelMessageId ?? null,
      result.errorMessage ?? null,
      result.retryBackoffSeconds ?? null,
      jobId,
    ]);
  }

  /**
   * Cancels pending reminder jobs for an occurrence or event (e.g. when cancelled by staff).
   */
  async cancelPendingJobsForOccurrence(
    occurrenceId: string,
    client?: PoolClient,
    reason: string = 'Event occurrence cancelled',
  ): Promise<number> {
    const executor = client || this.pool;
    const res = await executor.query(
      `
      UPDATE reminder_jobs
      SET status = 'cancelled', channel_delivery_status = 'cancelled', error_message = $2, updated_at = NOW()
      WHERE occurrence_id = $1 AND status IN ('pending', 'processing');
      `,
      [occurrenceId, reason],
    );
    return res.rowCount ?? 0;
  }

  /**
   * Atomically reconciles reminder jobs for a rescheduled occurrence:
   * 1. Cancels eligible pending/processing reminder jobs that are obsolete or whose scheduled time has passed.
   * 2. For each approved lead time, recalculates scheduled_for = newStartTime - leadTime.
   * 3. Upserts pending reminder jobs if scheduled_for > NOW().
   * 4. Strictly preserves already delivered ('completed') reminder jobs and prevents duplicate DMs.
   */
  async reconcileRemindersForRescheduledOccurrence(
    params: {
      guild_id: string;
      event_id: string;
      occurrence_id: string;
      start_time: Date;
      lead_time_minutes: number[];
    },
    client?: PoolClient,
    reason?: string,
  ): Promise<{ cancelledCount: number; createdOrUpdatedCount: number }> {
    const executor = client || this.pool;
    let cancelledCount = 0;
    let createdOrUpdatedCount = 0;

    // 1. Cancel pending/processing jobs whose lead time is no longer in lead_time_minutes
    const obsoleteRes = await executor.query(
      `
      UPDATE reminder_jobs
      SET status = 'cancelled',
          channel_delivery_status = 'cancelled',
          error_message = $2,
          updated_at = NOW()
      WHERE occurrence_id = $1
        AND status IN ('pending', 'processing')
        AND NOT (lead_time_minutes = ANY($3::int[]));
      `,
      [
        params.occurrence_id,
        reason || 'Occurrence rescheduled (lead time superseded)',
        params.lead_time_minutes,
      ],
    );
    cancelledCount += obsoleteRes.rowCount ?? 0;

    // 2. For each lead time in the approved policy:
    for (const leadTime of params.lead_time_minutes) {
      const scheduledFor = new Date(params.start_time.getTime() - leadTime * 60 * 1000);
      const isFuture = scheduledFor.getTime() > Date.now();

      if (!isFuture) {
        // If the new scheduled time would be in the past, cancel any active pending job for this lead time
        const pastRes = await executor.query(
          `
          UPDATE reminder_jobs
          SET status = 'cancelled',
              channel_delivery_status = 'cancelled',
              error_message = 'Rescheduled reminder scheduled_for is in the past (missed policy)',
              updated_at = NOW()
          WHERE occurrence_id = $1
            AND lead_time_minutes = $2
            AND status IN ('pending', 'processing');
          `,
          [params.occurrence_id, leadTime],
        );
        cancelledCount += pastRes.rowCount ?? 0;
        continue;
      }

      // Check if a job already exists for (occurrence_id, lead_time_minutes) with row lock
      const existingRes = await executor.query(
        `
        SELECT id, status, channel_delivery_status
        FROM reminder_jobs
        WHERE occurrence_id = $1 AND lead_time_minutes = $2
        ${client ? 'FOR UPDATE' : ''};
        `,
        [params.occurrence_id, leadTime],
      );

      const existingJob = existingRes.rows[0];

      if (!existingJob) {
        // Insert brand new pending reminder job
        const insertRes = await executor.query(
          `
          INSERT INTO reminder_jobs (
            guild_id,
            event_id,
            occurrence_id,
            lead_time_minutes,
            scheduled_for,
            status,
            channel_delivery_status
          ) VALUES ($1, $2, $3, $4, $5, 'pending', 'pending')
          ON CONFLICT (occurrence_id, lead_time_minutes) DO NOTHING
          RETURNING id;
          `,
          [params.guild_id, params.event_id, params.occurrence_id, leadTime, scheduledFor],
        );
        if ((insertRes.rowCount ?? 0) > 0) {
          createdOrUpdatedCount++;
        }
      } else {
        // Check if ANY component of this reminder has already been delivered:
        // 1. Is overall status 'completed'?
        // 2. Was channel announcement already confirmed delivered?
        // 3. Were member DMs already confirmed delivered?
        const isCompleted = existingJob.status === 'completed';
        const isChannelDelivered = ['sent', 'delivered'].includes(
          existingJob.channel_delivery_status,
        );

        let hasDeliveredDms = false;
        try {
          const dmCheckRes = await executor.query(
            `SELECT 1 FROM reminder_dm_deliveries WHERE job_id = $1 AND status IN ('delivered', 'sent') LIMIT 1;`,
            [existingJob.id],
          );
          hasDeliveredDms = (dmCheckRes.rowCount ?? 0) > 0;
        } catch {
          // Non-fatal if table not created yet in pre-migration/test env
        }

        if (isCompleted || isChannelDelivered || hasDeliveredDms) {
          // NEVER touch, reset, or resend an already delivered or partially delivered reminder job!
          logger.info('Skipping reminder reconciliation for already delivered job', {
            jobId: existingJob.id,
            occurrenceId: params.occurrence_id,
            leadTime,
            status: existingJob.status,
            channelDeliveryStatus: existingJob.channel_delivery_status,
            hasDeliveredDms,
          });
          continue;
        }

        // Job exists and was NEVER delivered (e.g. cancelled before execution or pending in future):
        // safely reactivate and update scheduled_for to the revised time
        const updateRes = await executor.query(
          `
          UPDATE reminder_jobs
          SET scheduled_for = $1,
              status = 'pending',
              channel_delivery_status = 'pending',
              attempts = 0,
              error_message = NULL,
              updated_at = NOW()
          WHERE id = $2;
          `,
          [scheduledFor, existingJob.id],
        );
        if ((updateRes.rowCount ?? 0) > 0) {
          createdOrUpdatedCount++;
        }
      }
    }

    return { cancelledCount, createdOrUpdatedCount };
  }

  async cancelPendingJobsForEvent(eventId: string, client?: PoolClient): Promise<number> {
    const executor = client || this.pool;
    const res = await executor.query(
      `
      UPDATE reminder_jobs
      SET status = 'cancelled', channel_delivery_status = 'cancelled', error_message = 'Event series cancelled', updated_at = NOW()
      WHERE event_id = $1 AND status IN ('pending', 'processing');
      `,
      [eventId],
    );
    return res.rowCount ?? 0;
  }

  /**
   * Records a member DM delivery attempt using canonical sent_at column.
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
        sent_at,
        error_message
      )
      VALUES (
        $1,
        $2,
        $3,
        $4,
        CASE WHEN $4 IN ('delivered', 'sent') THEN NOW() ELSE NULL END,
        $5
      )
      ON CONFLICT (job_id, user_id)
      DO UPDATE SET
        status = EXCLUDED.status,
        sent_at = EXCLUDED.sent_at,
        error_message = EXCLUDED.error_message,
        attempts = reminder_dm_deliveries.attempts + 1,
        updated_at = NOW();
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
   * Retrieves set of user IDs who have already successfully received a DM for a specific job.
   * Used during job retries to prevent duplicate DMs.
   */
  async getDeliveredMemberIdsForJob(jobId: string): Promise<Set<string>> {
    const query = `
      SELECT user_id
      FROM reminder_dm_deliveries
      WHERE job_id = $1 AND status IN ('delivered', 'sent');
    `;
    const res = await this.pool.query<{ user_id: string }>(query, [jobId]);
    return new Set(res.rows.map((r) => r.user_id));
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

  /**
   * Retrieves notification preferences for a batch of members in a guild.
   * Returns a Map of userId -> dmsEnabled. If absent, defaults to true (opted in).
   */
  async getMemberPreferencesBatch(
    guildId: string,
    userIds: string[],
  ): Promise<Map<string, boolean>> {
    const preferencesMap = new Map<string, boolean>();
    if (userIds.length === 0) return preferencesMap;

    const query = `
      SELECT user_id, dms_enabled
      FROM member_notification_preferences
      WHERE guild_id = $1 AND user_id = ANY($2::text[]);
    `;
    const res = await this.pool.query<{ user_id: string; dms_enabled: boolean }>(query, [
      guildId,
      userIds,
    ]);
    for (const row of res.rows) {
      preferencesMap.set(row.user_id, Boolean(row.dms_enabled));
    }

    // Default missing members to true
    for (const uid of userIds) {
      if (!preferencesMap.has(uid)) {
        preferencesMap.set(uid, true);
      }
    }

    return preferencesMap;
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
    cancelledJobs: number;
    channelDelivered: number;
    channelFailed: number;
    deliveredDms: number;
    failedDms: number;
    optedOutDms: number;
  }> {
    const jobStatsQuery = `
      SELECT 
        COUNT(*) FILTER (WHERE status = 'pending') as pending_count,
        COUNT(*) FILTER (WHERE status = 'completed') as completed_count,
        COUNT(*) FILTER (WHERE status = 'failed') as failed_count,
        COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled_count,
        COUNT(*) FILTER (WHERE channel_delivery_status IN ('delivered', 'sent')) as channel_delivered_count,
        COUNT(*) FILTER (WHERE channel_delivery_status = 'failed') as channel_failed_count
      FROM reminder_jobs
      WHERE guild_id = $1;
    `;
    const dmStatsQuery = `
      SELECT 
        COUNT(*) FILTER (WHERE status IN ('delivered', 'sent')) as delivered_count,
        COUNT(*) FILTER (WHERE status = 'failed') as failed_count,
        COUNT(*) FILTER (WHERE status = 'opted_out') as opted_out_count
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
      cancelledJobs: Number(jobsRes.rows[0]?.cancelled_count ?? 0),
      channelDelivered: Number(jobsRes.rows[0]?.channel_delivered_count ?? 0),
      channelFailed: Number(jobsRes.rows[0]?.channel_failed_count ?? 0),
      deliveredDms: Number(dmsRes.rows[0]?.delivered_count ?? 0),
      failedDms: Number(dmsRes.rows[0]?.failed_count ?? 0),
      optedOutDms: Number(dmsRes.rows[0]?.opted_out_count ?? 0),
    };
  }

  /**
   * Cancels pending and processing reminder jobs for multiple occurrences.
   */
  async cancelPendingJobsForOccurrences(
    occurrenceIds: string[],
    client?: PoolClient,
    reason: string = 'Bulk class schedule cleared',
  ): Promise<number> {
    if (occurrenceIds.length === 0) return 0;
    const executor = client || this.pool;
    const res = await executor.query(
      `
      UPDATE reminder_jobs
      SET status = 'cancelled', channel_delivery_status = 'cancelled', error_message = $2, updated_at = NOW()
      WHERE occurrence_id = ANY($1::uuid[]) AND status IN ('pending', 'processing');
      `,
      [occurrenceIds, reason],
    );
    return res.rowCount ?? 0;
  }

  /**
   * Counts active pending and processing reminder jobs for multiple occurrences.
   */
  async countPendingJobsForOccurrences(
    occurrenceIds: string[],
    client?: PoolClient,
  ): Promise<number> {
    if (occurrenceIds.length === 0) return 0;
    const executor = client || this.pool;
    const res = await executor.query<{ count: string }>(
      `
      SELECT COUNT(*)::text AS count
      FROM reminder_jobs
      WHERE occurrence_id = ANY($1::uuid[]) AND status IN ('pending', 'processing');
      `,
      [occurrenceIds],
    );
    return parseInt(res.rows[0]?.count ?? '0', 10);
  }
}
