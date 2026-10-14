import type pg from 'pg';
import type { SystemJobLease, CleanupAuditRecord } from '../types.js';

export class RetentionLeaseLostError extends Error {
  constructor(
    public readonly jobName: string,
    public readonly workerId: string,
    message: string = `Worker "${workerId}" lost lease for job "${jobName}" or lease has expired`,
  ) {
    super(message);
    this.name = 'RetentionLeaseLostError';
  }
}

interface RawLeaseRow {
  job_name: string;
  locked_by: string | null;
  locked_at: string | Date | null;
  lease_expires_at: string | Date | null;
  last_run_at: string | Date | null;
  last_success_at: string | Date | null;
  last_error: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface RawAuditRow {
  id: string;
  job_name: string;
  run_by: string;
  started_at: string | Date;
  completed_at: string | Date;
  is_dry_run: boolean;
  occurrences_deleted: number;
  reminder_jobs_deleted: number;
  announcement_deliveries_deleted: number;
  status: 'success' | 'partial_failure' | 'failed';
  error_message: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string | Date;
}

function mapLeaseRow(row: RawLeaseRow): SystemJobLease {
  return {
    job_name: row.job_name,
    locked_by: row.locked_by,
    locked_at: row.locked_at ? new Date(row.locked_at) : null,
    lease_expires_at: row.lease_expires_at ? new Date(row.lease_expires_at) : null,
    last_run_at: row.last_run_at ? new Date(row.last_run_at) : null,
    last_success_at: row.last_success_at ? new Date(row.last_success_at) : null,
    last_error: row.last_error,
    created_at: new Date(row.created_at),
    updated_at: new Date(row.updated_at),
  };
}

function mapAuditRow(row: RawAuditRow): CleanupAuditRecord {
  return {
    id: String(row.id),
    job_name: row.job_name,
    run_by: row.run_by,
    started_at: new Date(row.started_at),
    completed_at: new Date(row.completed_at),
    is_dry_run: row.is_dry_run,
    occurrences_deleted: Number(row.occurrences_deleted),
    reminder_jobs_deleted: Number(row.reminder_jobs_deleted),
    announcement_deliveries_deleted: Number(row.announcement_deliveries_deleted),
    status: row.status,
    error_message: row.error_message,
    metadata: row.metadata,
  };
}

export class RetentionRepository {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Atomically acquires a distributed lease for a background job.
   * Succeeds only if:
   * 1. The lease is unheld or has expired.
   * 2. The job has never succeeded, OR at least minIntervalDays have elapsed since last_success_at.
   */
  async acquireLease(
    jobName: string,
    workerId: string,
    leaseDurationSeconds: number = 600,
    minIntervalDays: number = 10,
  ): Promise<SystemJobLease | null> {
    const query = `
      UPDATE system_job_leases
      SET locked_by = $1,
          locked_at = NOW(),
          lease_expires_at = NOW() + ($2 || ' seconds')::INTERVAL,
          updated_at = NOW()
      WHERE job_name = $3
        AND (locked_by IS NULL OR lease_expires_at < NOW())
        AND (last_success_at IS NULL OR last_success_at <= NOW() - ($4 || ' days')::INTERVAL)
      RETURNING *;
    `;
    const params = [workerId, leaseDurationSeconds, jobName, minIntervalDays];
    const res = await this.pool.query<RawLeaseRow>(query, params);

    if ((res.rowCount ?? 0) === 0 || !res.rows[0]) {
      return null;
    }

    return mapLeaseRow(res.rows[0]);
  }

  /**
   * Releases an acquired lease.
   * On success: sets last_success_at = NOW(), last_run_at = NOW(), clears error and lock.
   * On failure: sets last_run_at = NOW(), records last_error, clears lock without updating last_success_at.
   * This guarantees failed runs can retry without waiting another 10 days.
   */
  async releaseLease(
    jobName: string,
    workerId: string,
    outcome: { success: boolean; error?: string | null },
  ): Promise<boolean> {
    let query: string;
    let params: unknown[];

    if (outcome.success) {
      query = `
        UPDATE system_job_leases
        SET locked_by = NULL,
            locked_at = NULL,
            lease_expires_at = NULL,
            last_run_at = NOW(),
            last_success_at = NOW(),
            last_error = NULL,
            updated_at = NOW()
        WHERE job_name = $1 AND locked_by = $2;
      `;
      params = [jobName, workerId];
    } else {
      query = `
        UPDATE system_job_leases
        SET locked_by = NULL,
            locked_at = NULL,
            lease_expires_at = NULL,
            last_run_at = NOW(),
            last_error = $3,
            updated_at = NOW()
        WHERE job_name = $1 AND locked_by = $2;
      `;
      params = [jobName, workerId, outcome.error ?? null];
    }

    const res = await this.pool.query(query, params);
    return (res.rowCount ?? 0) > 0;
  }

  /**
   * Retrieves the current lease state for a job.
   */
  async getLease(jobName: string): Promise<SystemJobLease | null> {
    const res = await this.pool.query<RawLeaseRow>(
      'SELECT * FROM system_job_leases WHERE job_name = $1;',
      [jobName],
    );
    if ((res.rowCount ?? 0) === 0 || !res.rows[0]) return null;
    return mapLeaseRow(res.rows[0]);
  }

  /**
   * Counts past occurrences eligible for deletion without performing any mutation.
   * Eligible: COALESCE(end_time, start_time) < cutoffDate AND no pending/processing reminders.
   */
  async countEligibleOccurrences(cutoffDate: Date): Promise<number> {
    const query = `
      SELECT COUNT(*)::int AS count
      FROM event_occurrences o
      WHERE COALESCE(o.end_time, o.start_time) < $1
        AND NOT EXISTS (
          SELECT 1 FROM reminder_jobs r
          WHERE r.occurrence_id = o.id
            AND r.status IN ('pending', 'processing')
        );
    `;
    const res = await this.pool.query<{ count: number }>(query, [cutoffDate]);
    return Number(res.rows[0]?.count ?? 0);
  }

  /**
   * Deletes past occurrences in a bounded batch of at most 500 rows.
   * Preserves active occurrences, occurrences within the 10-day retention window,
   * and occurrences with active pending or processing reminders.
   * Atomically fenced against system_job_leases with FOR SHARE row locking,
   * matching workerId, and a 10-second lease expiration safety buffer.
   * Throws RetentionLeaseLostError if the lease is expired, has <= 10s remaining, or is owned by another worker.
   */
  async deletePastOccurrencesBatch(
    cutoffDate: Date,
    workerId: string,
    limit: number = 500,
    jobName: string = 'data_retention_cleanup',
  ): Promise<number> {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const query = `
      WITH lease_check AS (
        SELECT locked_by, lease_expires_at
        FROM system_job_leases
        WHERE job_name = $1
        FOR SHARE
      ),
      valid_lease AS (
        SELECT 1
        FROM lease_check
        WHERE locked_by = $2 AND lease_expires_at > NOW() + INTERVAL '10 seconds'
      ),
      to_delete AS (
        SELECT o.id
        FROM event_occurrences o
        WHERE EXISTS (SELECT 1 FROM valid_lease)
          AND COALESCE(o.end_time, o.start_time) < $3
          AND NOT EXISTS (
            SELECT 1 FROM reminder_jobs r
            WHERE r.occurrence_id = o.id
              AND r.status IN ('pending', 'processing')
          )
        ORDER BY COALESCE(o.end_time, o.start_time) ASC
        LIMIT $4
      ),
      deleted AS (
        DELETE FROM event_occurrences
        WHERE id IN (SELECT id FROM to_delete)
        RETURNING id
      )
      SELECT 
        (SELECT COUNT(*)::int FROM deleted) AS deleted_count,
        EXISTS (SELECT 1 FROM valid_lease) AS lease_valid;
    `;
    const res = await this.pool.query<{ deleted_count: number; lease_valid: boolean }>(query, [
      jobName,
      workerId,
      cutoffDate,
      boundedLimit,
    ]);

    const row = res.rows[0];
    if (!row || !row.lease_valid) {
      throw new RetentionLeaseLostError(jobName, workerId);
    }

    return Number(row.deleted_count ?? 0);
  }

  /**
   * Counts eligible reminder jobs for dry-run inspection.
   * Eligible: scheduled_for < cutoffDate AND status in ('completed', 'failed', 'cancelled').
   */
  async countEligibleReminderJobs(cutoffDate: Date): Promise<number> {
    const query = `
      SELECT COUNT(*)::int AS count
      FROM reminder_jobs r
      WHERE r.scheduled_for < $1
        AND r.status IN ('completed', 'failed', 'cancelled');
    `;
    const res = await this.pool.query<{ count: number }>(query, [cutoffDate]);
    return Number(res.rows[0]?.count ?? 0);
  }

  /**
   * Deletes eligible reminder jobs in a bounded batch of at most 500 rows.
   * Respects foreign keys and preserves pending or processing reminder work.
   * Atomically fenced against system_job_leases with FOR SHARE row locking,
   * matching workerId, and a 10-second lease expiration safety buffer.
   * Throws RetentionLeaseLostError if the lease is expired, has <= 10s remaining, or is owned by another worker.
   */
  async deleteEligibleReminderJobsBatch(
    cutoffDate: Date,
    workerId: string,
    limit: number = 500,
    jobName: string = 'data_retention_cleanup',
  ): Promise<number> {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const query = `
      WITH lease_check AS (
        SELECT locked_by, lease_expires_at
        FROM system_job_leases
        WHERE job_name = $1
        FOR SHARE
      ),
      valid_lease AS (
        SELECT 1
        FROM lease_check
        WHERE locked_by = $2 AND lease_expires_at > NOW() + INTERVAL '10 seconds'
      ),
      to_delete AS (
        SELECT r.id
        FROM reminder_jobs r
        WHERE EXISTS (SELECT 1 FROM valid_lease)
          AND r.scheduled_for < $3
          AND r.status IN ('completed', 'failed', 'cancelled')
        ORDER BY r.scheduled_for ASC
        LIMIT $4
      ),
      deleted AS (
        DELETE FROM reminder_jobs
        WHERE id IN (SELECT id FROM to_delete)
        RETURNING id
      )
      SELECT 
        (SELECT COUNT(*)::int FROM deleted) AS deleted_count,
        EXISTS (SELECT 1 FROM valid_lease) AS lease_valid;
    `;
    const res = await this.pool.query<{ deleted_count: number; lease_valid: boolean }>(query, [
      jobName,
      workerId,
      cutoffDate,
      boundedLimit,
    ]);

    const row = res.rows[0];
    if (!row || !row.lease_valid) {
      throw new RetentionLeaseLostError(jobName, workerId);
    }

    return Number(row.deleted_count ?? 0);
  }

  /**
   * Counts eligible announcement deliveries for dry-run inspection.
   * Eligible: parent announcement in ('completed', 'failed', 'cancelled') AND a.updated_at < cutoffDate.
   */
  async countEligibleAnnouncementDeliveries(cutoffDate: Date): Promise<number> {
    const query = `
      SELECT COUNT(*)::int AS count
      FROM announcement_deliveries d
      JOIN announcements a ON a.id = d.announcement_id
      WHERE a.status IN ('completed', 'failed', 'cancelled')
        AND a.updated_at < $1;
    `;
    const res = await this.pool.query<{ count: number }>(query, [cutoffDate]);
    return Number(res.rows[0]?.count ?? 0);
  }

  /**
   * Deletes eligible announcement deliveries in a bounded batch of at most 500 rows.
   * Never deletes parent announcement rows or Discord messages.
   * Atomically fenced against system_job_leases with FOR SHARE row locking,
   * matching workerId, and a 10-second lease expiration safety buffer.
   * Throws RetentionLeaseLostError if the lease is expired, has <= 10s remaining, or is owned by another worker.
   */
  async deleteEligibleAnnouncementDeliveriesBatch(
    cutoffDate: Date,
    workerId: string,
    limit: number = 500,
    jobName: string = 'data_retention_cleanup',
  ): Promise<number> {
    const boundedLimit = Math.max(1, Math.min(limit, 500));
    const query = `
      WITH lease_check AS (
        SELECT locked_by, lease_expires_at
        FROM system_job_leases
        WHERE job_name = $1
        FOR SHARE
      ),
      valid_lease AS (
        SELECT 1
        FROM lease_check
        WHERE locked_by = $2 AND lease_expires_at > NOW() + INTERVAL '10 seconds'
      ),
      to_delete AS (
        SELECT d.id
        FROM announcement_deliveries d
        JOIN announcements a ON a.id = d.announcement_id
        WHERE EXISTS (SELECT 1 FROM valid_lease)
          AND a.status IN ('completed', 'failed', 'cancelled')
          AND a.updated_at < $3
        ORDER BY d.created_at ASC
        LIMIT $4
      ),
      deleted AS (
        DELETE FROM announcement_deliveries
        WHERE id IN (SELECT id FROM to_delete)
        RETURNING id
      )
      SELECT 
        (SELECT COUNT(*)::int FROM deleted) AS deleted_count,
        EXISTS (SELECT 1 FROM valid_lease) AS lease_valid;
    `;
    const res = await this.pool.query<{ deleted_count: number; lease_valid: boolean }>(query, [
      jobName,
      workerId,
      cutoffDate,
      boundedLimit,
    ]);

    const row = res.rows[0];
    if (!row || !row.lease_valid) {
      throw new RetentionLeaseLostError(jobName, workerId);
    }

    return Number(row.deleted_count ?? 0);
  }

  /**
   * Records a cleanup audit entry to the system_cleanup_logs table.
   */
  async recordCleanupAudit(record: CleanupAuditRecord): Promise<void> {
    const query = `
      INSERT INTO system_cleanup_logs (
        job_name, run_by, started_at, completed_at, is_dry_run,
        occurrences_deleted, reminder_jobs_deleted, announcement_deliveries_deleted,
        status, error_message, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11);
    `;
    const params = [
      record.job_name,
      record.run_by,
      record.started_at,
      record.completed_at,
      record.is_dry_run,
      record.occurrences_deleted,
      record.reminder_jobs_deleted,
      record.announcement_deliveries_deleted,
      record.status,
      record.error_message ?? null,
      record.metadata ? JSON.stringify(record.metadata) : null,
    ];
    await this.pool.query(query, params);
  }

  /**
   * Fetches recent cleanup audit logs for observability.
   */
  async getRecentAuditLogs(
    jobName: string = 'data_retention_cleanup',
    limit: number = 10,
  ): Promise<CleanupAuditRecord[]> {
    const query = `
      SELECT *
      FROM system_cleanup_logs
      WHERE job_name = $1
      ORDER BY created_at DESC
      LIMIT $2;
    `;
    const res = await this.pool.query<RawAuditRow>(query, [jobName, limit]);
    return res.rows.map(mapAuditRow);
  }
}
