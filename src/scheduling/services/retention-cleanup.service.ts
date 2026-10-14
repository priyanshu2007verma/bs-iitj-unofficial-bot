import { randomUUID } from 'node:crypto';
import {
  RetentionRepository,
  RetentionLeaseLostError,
} from '../repositories/retention.repository.js';
import type { RetentionCleanupOptions, RetentionCleanupResult } from '../types.js';
import { logger } from '../../shared/logger.js';

export class RetentionCleanupService {
  private readonly isEnabled: boolean;
  private readonly defaultDryRun: boolean;
  private readonly defaultRetentionDays: number;
  private readonly defaultBatchSize: number;
  private readonly workerId: string;

  constructor(
    private readonly retentionRepo: RetentionRepository,
    options?: {
      isEnabled?: boolean;
      isDryRun?: boolean;
      retentionDays?: number;
      batchSize?: number;
      workerId?: string;
    },
  ) {
    this.isEnabled = options?.isEnabled ?? false;
    this.defaultDryRun = options?.isDryRun ?? false;
    this.defaultRetentionDays = options?.retentionDays ?? 10;
    this.defaultBatchSize = Math.min(options?.batchSize ?? 500, 500);
    this.workerId = options?.workerId ?? `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
  }

  /**
   * Returns whether destructive/live data retention cleanup is enabled.
   */
  isCleanupEnabled(): boolean {
    return this.isEnabled;
  }

  /**
   * Executes a retention cleanup cycle.
   * If cleanup is disabled by configuration, skips execution and returns null.
   * Attempts to acquire a distributed lease. If unacquired (already running or not due), returns null.
   */
  async executeCleanup(options?: RetentionCleanupOptions): Promise<RetentionCleanupResult | null> {
    const isDryRun = options?.isDryRun ?? this.defaultDryRun;

    // Guard: Destructive cleanup must be explicitly enabled unless running in dry-run mode
    if (!this.isEnabled && !isDryRun) {
      logger.debug(
        'Data retention cleanup is disabled by configuration (ENABLE_DATA_RETENTION_CLEANUP=false). Skipping.',
      );
      return null;
    }

    const retentionDays = options?.retentionDays ?? this.defaultRetentionDays;
    const batchSize = Math.max(1, Math.min(options?.batchSize ?? this.defaultBatchSize, 500));
    const workerId = options?.workerId ?? this.workerId;
    const jobName = 'data_retention_cleanup';

    // 1. Attempt distributed lease acquisition (600s lease window, minIntervalDays = retentionDays)
    const lease = await this.retentionRepo.acquireLease(jobName, workerId, 600, retentionDays);

    if (!lease) {
      logger.debug(
        'Retention cleanup lease acquisition skipped (already active, not expired, or interval not elapsed)',
        { workerId, jobName },
      );
      return null;
    }

    const startedAt = new Date();
    const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

    // 2. Dry-Run Execution Branch (Zero Destructive SQL)
    if (isDryRun) {
      logger.info('Executing data retention cleanup in DRY-RUN mode...', {
        retentionDays,
        cutoffDate: cutoffDate.toISOString(),
        workerId,
      });

      try {
        const occCount = await this.retentionRepo.countEligibleOccurrences(cutoffDate);
        const remCount = await this.retentionRepo.countEligibleReminderJobs(cutoffDate);
        const annCount = await this.retentionRepo.countEligibleAnnouncementDeliveries(cutoffDate);

        const completedAt = new Date();
        const durationMs = completedAt.getTime() - startedAt.getTime();

        await this.retentionRepo.recordCleanupAudit({
          job_name: jobName,
          run_by: workerId,
          started_at: startedAt,
          completed_at: completedAt,
          is_dry_run: true,
          occurrences_deleted: occCount,
          reminder_jobs_deleted: remCount,
          announcement_deliveries_deleted: annCount,
          status: 'success',
          metadata: { retentionDays, cutoffDate: cutoffDate.toISOString() },
        });

        // Release lease without updating last_success_at so live run is not delayed
        await this.retentionRepo.releaseLease(jobName, workerId, {
          success: false,
          error: 'dry_run_completed',
        });

        logger.info('Completed DRY-RUN retention cleanup audit', {
          eligibleOccurrences: occCount,
          eligibleReminders: remCount,
          eligibleAnnouncementDeliveries: annCount,
          durationMs,
        });

        return {
          isDryRun: true,
          occurrencesDeleted: occCount,
          reminderJobsDeleted: remCount,
          announcementDeliveriesDeleted: annCount,
          status: 'success',
          durationMs,
        };
      } catch (dryRunErr) {
        const errorMsg = dryRunErr instanceof Error ? dryRunErr.message : String(dryRunErr);
        await this.retentionRepo.releaseLease(jobName, workerId, {
          success: false,
          error: errorMsg,
        });
        throw dryRunErr;
      }
    }

    // 3. Live Destructive Execution Branch (Bounded Batches <= 500)
    logger.info('Executing live data retention cleanup...', {
      retentionDays,
      batchSize,
      cutoffDate: cutoffDate.toISOString(),
      workerId,
    });

    let totalOccurrencesDeleted = 0;
    let totalRemindersDeleted = 0;
    let totalAnnouncementDeliveriesDeleted = 0;
    let runError: string | null = null;
    let status: 'success' | 'partial_failure' | 'failed' = 'success';

    let leaseLost = false;

    // Sub-task 1: Purge past event occurrences (cascades to child reminders & DMs)
    try {
      let batchDeleted = 0;
      do {
        batchDeleted = await this.retentionRepo.deletePastOccurrencesBatch(
          cutoffDate,
          workerId,
          batchSize,
          jobName,
        );
        totalOccurrencesDeleted += batchDeleted;
      } while (batchDeleted === batchSize);
    } catch (occErr) {
      if (occErr instanceof RetentionLeaseLostError) {
        logger.warn('Retention cleanup halted: lease lost during occurrences cleanup', {
          workerId,
          jobName,
        });
        runError = occErr.message;
        status = 'failed';
        leaseLost = true;
      } else {
        const msg = occErr instanceof Error ? occErr.message : String(occErr);
        logger.error('Error during occurrences retention cleanup batch', occErr);
        runError = `Occurrences cleanup: ${msg}`;
        status = 'partial_failure';
      }
    }

    // Sub-task 2: Purge eligible completed/failed/cancelled reminder jobs (only if lease not lost)
    if (!leaseLost) {
      try {
        let batchDeleted = 0;
        do {
          batchDeleted = await this.retentionRepo.deleteEligibleReminderJobsBatch(
            cutoffDate,
            workerId,
            batchSize,
            jobName,
          );
          totalRemindersDeleted += batchDeleted;
        } while (batchDeleted === batchSize);
      } catch (remErr) {
        if (remErr instanceof RetentionLeaseLostError) {
          logger.warn('Retention cleanup halted: lease lost during reminders cleanup', {
            workerId,
            jobName,
          });
          runError = runError ? `${runError}; ${remErr.message}` : remErr.message;
          status = 'failed';
          leaseLost = true;
        } else {
          const msg = remErr instanceof Error ? remErr.message : String(remErr);
          logger.error('Error during reminder jobs retention cleanup batch', remErr);
          runError = runError ? `${runError}; Reminders: ${msg}` : `Reminders: ${msg}`;
          status = 'partial_failure';
        }
      }
    }

    // Sub-task 3: Purge eligible announcement deliveries (only if lease not lost)
    if (!leaseLost) {
      try {
        let batchDeleted = 0;
        do {
          batchDeleted = await this.retentionRepo.deleteEligibleAnnouncementDeliveriesBatch(
            cutoffDate,
            workerId,
            batchSize,
            jobName,
          );
          totalAnnouncementDeliveriesDeleted += batchDeleted;
        } while (batchDeleted === batchSize);
      } catch (annErr) {
        if (annErr instanceof RetentionLeaseLostError) {
          logger.warn('Retention cleanup halted: lease lost during announcements cleanup', {
            workerId,
            jobName,
          });
          runError = runError ? `${runError}; ${annErr.message}` : annErr.message;
          status = 'failed';
          leaseLost = true;
        } else {
          const msg = annErr instanceof Error ? annErr.message : String(annErr);
          logger.error('Error during announcement deliveries retention cleanup batch', annErr);
          runError = runError ? `${runError}; Announcements: ${msg}` : `Announcements: ${msg}`;
          status = 'partial_failure';
        }
      }
    }

    const completedAt = new Date();
    const durationMs = completedAt.getTime() - startedAt.getTime();

    if (leaseLost) {
      status = 'failed';
    } else if (
      status === 'partial_failure' &&
      totalOccurrencesDeleted === 0 &&
      totalRemindersDeleted === 0 &&
      totalAnnouncementDeliveriesDeleted === 0
    ) {
      status = 'failed';
    }

    const isSuccess = !leaseLost && status === 'success';

    // Record persistent cleanup audit record
    try {
      await this.retentionRepo.recordCleanupAudit({
        job_name: jobName,
        run_by: workerId,
        started_at: startedAt,
        completed_at: completedAt,
        is_dry_run: false,
        occurrences_deleted: totalOccurrencesDeleted,
        reminder_jobs_deleted: totalRemindersDeleted,
        announcement_deliveries_deleted: totalAnnouncementDeliveriesDeleted,
        status,
        error_message: runError,
        metadata: { retentionDays, batchSize, cutoffDate: cutoffDate.toISOString(), leaseLost },
      });
    } catch (auditErr) {
      logger.error('Failed to persist cleanup audit record', auditErr);
    }

    // Release lease only if we did not lose lease ownership
    if (!leaseLost) {
      await this.retentionRepo.releaseLease(jobName, workerId, {
        success: isSuccess,
        error: runError,
      });
    }

    logger.info('Completed data retention cleanup cycle', {
      status,
      totalOccurrencesDeleted,
      totalRemindersDeleted,
      totalAnnouncementDeliveriesDeleted,
      durationMs,
    });

    return {
      isDryRun: false,
      occurrencesDeleted: totalOccurrencesDeleted,
      reminderJobsDeleted: totalRemindersDeleted,
      announcementDeliveriesDeleted: totalAnnouncementDeliveriesDeleted,
      status,
      durationMs,
      error: runError ?? undefined,
    };
  }
}
