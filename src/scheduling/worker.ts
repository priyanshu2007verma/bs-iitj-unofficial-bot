import { ReminderRepository } from './repositories/reminder.repository.js';
import { ScheduleService } from './services/schedule.service.js';
import { NotificationService } from './services/notification.service.js';
import type { AnnouncementService } from '../announcements/services/announcement.service.js';
import type { RetentionCleanupService } from './services/retention-cleanup.service.js';
import type { MoodleCalendarSyncService } from '../calendar/services/moodle-sync.service.js';
import { logger } from '../shared/logger.js';

export interface SchedulerWorkerOptions {
  pollIntervalMs?: number; // default: 30000 (30s)
  batchSize?: number; // default: 10
  projectionIntervalMs?: number; // default: 43200000 (12 hours)
  retentionService?: RetentionCleanupService;
  calendarSyncService?: MoodleCalendarSyncService;
  calendarSyncIntervalMs?: number; // default: 3600000 (1 hour)
  enableCalendarSync?: boolean; // default: false
}

export interface WorkerProjectionStatus {
  lastAttemptAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  guildsProcessed: number;
  totalGenerated: number;
  failedGuilds: number;
}

export interface WorkerStatus {
  isRunning: boolean;
  isProcessing: boolean;
  isProjecting: boolean;
  startedAt: Date | null;
  stoppedAt: Date | null;
  lastTickStartedAt: Date | null;
  lastSuccessfulTickAt: Date | null;
  lastTickError: string | null;
  lastTickErrorAt: Date | null;
  consecutiveTickErrors: number;
  jobsProcessedLastTick: number;
  totalJobsProcessed: number;
  projection: WorkerProjectionStatus;
}

let activeWorkerInstance: SchedulerWorker | null = null;

export function getActiveSchedulerWorker(): SchedulerWorker | null {
  return activeWorkerInstance;
}

export function setActiveSchedulerWorker(worker: SchedulerWorker | null): void {
  activeWorkerInstance = worker;
}

export class SchedulerWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunning: boolean = false;
  private isProcessing: boolean = false;
  private isProjecting: boolean = false;
  private lastProjectionAt: number = 0;
  private pollIntervalMs: number;
  private batchSize: number;
  private projectionIntervalMs: number;

  // Observability state tracking (in-memory)
  private startedAt: Date | null = null;
  private stoppedAt: Date | null = null;
  private lastTickStartedAt: Date | null = null;
  private lastSuccessfulTickAt: Date | null = null;
  private lastTickError: string | null = null;
  private lastTickErrorAt: Date | null = null;
  private consecutiveTickErrors: number = 0;
  private jobsProcessedLastTick: number = 0;
  private totalJobsProcessed: number = 0;

  // Projection status tracking
  private lastProjectionAttemptAt: Date | null = null;
  private lastProjectionSuccessAt: Date | null = null;
  private lastProjectionError: string | null = null;
  private lastProjectionGuildsProcessed: number = 0;
  private lastProjectionTotalGenerated: number = 0;
  private lastProjectionFailedGuilds: number = 0;

  private readonly retentionService?: RetentionCleanupService;
  private readonly calendarSyncService?: MoodleCalendarSyncService;
  private readonly calendarSyncIntervalMs: number;
  private readonly enableCalendarSync: boolean;
  private lastCalendarSyncAt: number = 0;

  constructor(
    private readonly reminderRepo: ReminderRepository,
    readonly scheduleService: ScheduleService,
    private readonly notificationService: NotificationService,
    private readonly announcementService?: AnnouncementService,
    optionsOrRetention?: SchedulerWorkerOptions | RetentionCleanupService,
    maybeOptions?: SchedulerWorkerOptions,
  ) {
    let options: SchedulerWorkerOptions | undefined;
    if (optionsOrRetention && 'executeCleanup' in optionsOrRetention) {
      this.retentionService = optionsOrRetention as RetentionCleanupService;
      options = maybeOptions;
    } else {
      options = optionsOrRetention as SchedulerWorkerOptions | undefined;
      this.retentionService = options?.retentionService;
    }
    this.pollIntervalMs = options?.pollIntervalMs ?? 30000;
    this.batchSize = options?.batchSize ?? 10;
    this.projectionIntervalMs = options?.projectionIntervalMs ?? 12 * 60 * 60 * 1000; // 12 hours
    this.calendarSyncService = options?.calendarSyncService;
    this.calendarSyncIntervalMs = options?.calendarSyncIntervalMs ?? 60 * 60 * 1000; // 1 hour
    this.enableCalendarSync = options?.enableCalendarSync ?? false;
  }

  /**
   * Returns the attached RetentionCleanupService if configured.
   */
  getRetentionService(): RetentionCleanupService | undefined {
    return this.retentionService;
  }

  /**
   * Returns the attached MoodleCalendarSyncService if configured.
   */
  getCalendarSyncService(): MoodleCalendarSyncService | undefined {
    return this.calendarSyncService;
  }

  /**
   * Returns a snapshot of the worker operational status.
   */
  getStatus(): WorkerStatus {
    return {
      isRunning: this.isRunning,
      isProcessing: this.isProcessing,
      isProjecting: this.isProjecting,
      startedAt: this.startedAt,
      stoppedAt: this.stoppedAt,
      lastTickStartedAt: this.lastTickStartedAt,
      lastSuccessfulTickAt: this.lastSuccessfulTickAt,
      lastTickError: this.lastTickError,
      lastTickErrorAt: this.lastTickErrorAt,
      consecutiveTickErrors: this.consecutiveTickErrors,
      jobsProcessedLastTick: this.jobsProcessedLastTick,
      totalJobsProcessed: this.totalJobsProcessed,
      projection: {
        lastAttemptAt: this.lastProjectionAttemptAt,
        lastSuccessAt: this.lastProjectionSuccessAt,
        lastError: this.lastProjectionError,
        guildsProcessed: this.lastProjectionGuildsProcessed,
        totalGenerated: this.lastProjectionTotalGenerated,
        failedGuilds: this.lastProjectionFailedGuilds,
      },
    };
  }

  /**
   * Starts the background scheduler loop.
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.startedAt = new Date();
    this.stoppedAt = null;
    logger.info('Starting Academic Scheduler Worker...', {
      intervalMs: this.pollIntervalMs,
      projectionIntervalMs: this.projectionIntervalMs,
    });

    // Run immediate cycle then schedule
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  /**
   * Gracefully stops the worker.
   */
  async stop(): Promise<void> {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.stoppedAt = new Date();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logger.info('Stopping Academic Scheduler Worker...');

    // Wait if a tick or projection is currently processing
    let checks = 0;
    while ((this.isProcessing || this.isProjecting) && checks < 20) {
      await new Promise((res) => setTimeout(res, 250));
      checks++;
    }
    logger.info('Academic Scheduler Worker stopped.');
  }

  /**
   * Executes a single polling and dispatch cycle.
   */
  async tick(): Promise<void> {
    if (!this.isRunning || this.isProcessing) {
      return;
    }

    this.isProcessing = true;
    this.lastTickStartedAt = new Date();
    this.jobsProcessedLastTick = 0;
    try {
      // 1. Check if rolling-window projection is due (startup or every 12 hours)
      await this.maybeRunRollingProjection();

      // 2. Stale job recovery
      const recovered = await this.reminderRepo.recoverStaleJobs(5);
      if (recovered > 0) {
        logger.warn('Recovered stale reminder jobs', { recoveredCount: recovered });
      }

      // 3. Claim due jobs using atomic FOR UPDATE SKIP LOCKED
      const jobs = await this.reminderRepo.claimDueJobs(this.batchSize);
      if (jobs.length > 0) {
        logger.info('Claimed due reminder jobs for processing', { claimedCount: jobs.length });
        for (const job of jobs) {
          await this.notificationService.processJob(job);
        }
        this.jobsProcessedLastTick = jobs.length;
        this.totalJobsProcessed += jobs.length;
      }

      // 4. Periodic Announcement Dispatcher tick (isolated from academic reminder failures)
      if (this.announcementService) {
        try {
          await this.announcementService.tick();
        } catch (announcementErr) {
          logger.error('Error during AnnouncementService background tick in SchedulerWorker', {
            error:
              announcementErr instanceof Error ? announcementErr.message : String(announcementErr),
          });
        }
      }

      // 5. Periodic Schedule Correction Outbox recovery sweep (isolated from other background tasks)
      if (typeof this.scheduleService?.processPendingCorrectionNotices === 'function') {
        try {
          const outboxResult =
            await this.scheduleService.processPendingCorrectionNotices('scheduler-worker');
          if (outboxResult.processed > 0) {
            logger.info('Processed pending schedule correction notices from outbox', {
              processed: outboxResult.processed,
              sent: outboxResult.sent,
              failed: outboxResult.failed,
            });
          }
        } catch (outboxErr) {
          logger.error('Error during schedule correction outbox processing in SchedulerWorker', {
            error: outboxErr instanceof Error ? outboxErr.message : String(outboxErr),
          });
        }
      }

      // 6. Periodic Data Retention & Cleanup tick (isolated from other background tasks)
      if (this.retentionService) {
        try {
          await this.retentionService.executeCleanup();
        } catch (retentionErr) {
          logger.error('Error during RetentionCleanupService background tick in SchedulerWorker', {
            error: retentionErr instanceof Error ? retentionErr.message : String(retentionErr),
          });
        }
      }

      // 7. Periodic Moodle Calendar Sync tick (isolated from reminder jobs and retention cleanup)
      if (this.calendarSyncService && this.enableCalendarSync) {
        const now = Date.now();
        if (now - this.lastCalendarSyncAt >= this.calendarSyncIntervalMs) {
          try {
            logger.info('Executing scheduled Moodle calendar background synchronization...');
            await this.calendarSyncService.syncAllEnabledGuilds();
            this.lastCalendarSyncAt = now;
          } catch (syncErr) {
            logger.error('Error during scheduled Moodle calendar sync in SchedulerWorker', {
              error: syncErr instanceof Error ? syncErr.message : String(syncErr),
            });
          }
        }
      }

      // Record successful tick progress
      this.lastSuccessfulTickAt = new Date();
      this.consecutiveTickErrors = 0;
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.lastTickError = errorMsg;
      this.lastTickErrorAt = new Date();
      this.consecutiveTickErrors++;
      logger.error('Error occurred during SchedulerWorker tick cycle', err);
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Projects recurring event occurrences and reminder jobs 28 days forward
   * across all active guilds if the projection interval has elapsed.
   */
  async maybeRunRollingProjection(force: boolean = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastProjectionAt < this.projectionIntervalMs) {
      return;
    }

    if (this.isProjecting) {
      return;
    }

    this.isProjecting = true;
    this.lastProjectionAttemptAt = new Date();
    try {
      logger.info('Running rolling-window schedule projection across active guilds...');
      const result = await this.scheduleService.projectAllActiveGuildsRollingOccurrences(28);
      this.lastProjectionAt = now;
      this.lastProjectionSuccessAt = new Date();
      this.lastProjectionGuildsProcessed = result.guildsProcessed;
      this.lastProjectionTotalGenerated = result.totalGenerated;
      this.lastProjectionFailedGuilds = result.failedGuilds ?? 0;

      if (result.failedGuilds && result.failedGuilds > 0) {
        this.lastProjectionError = `Partial failure: ${result.failedGuilds} guild(s) failed projection`;
        logger.warn('Rolling-window schedule projection completed with partial failures', {
          guildsProcessed: result.guildsProcessed,
          totalGenerated: result.totalGenerated,
          failedGuilds: result.failedGuilds,
        });
      } else {
        this.lastProjectionError = null;
        logger.info('Completed rolling-window schedule projection', {
          guildsProcessed: result.guildsProcessed,
          totalGenerated: result.totalGenerated,
        });
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.lastProjectionError = errorMsg;
      // Log error but do not crash worker; allow next tick to continue dispatching reminders
      logger.error('Error occurred during rolling-window schedule projection', err);
    } finally {
      this.isProjecting = false;
    }
  }
}
