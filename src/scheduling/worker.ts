import { ReminderRepository } from './repositories/reminder.repository.js';
import { ScheduleService } from './services/schedule.service.js';
import { NotificationService } from './services/notification.service.js';
import { logger } from '../shared/logger.js';

export interface SchedulerWorkerOptions {
  pollIntervalMs?: number; // default: 30000 (30s)
  batchSize?: number; // default: 10
  projectionIntervalMs?: number; // default: 43200000 (12 hours)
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

  constructor(
    private readonly reminderRepo: ReminderRepository,
    readonly scheduleService: ScheduleService,
    private readonly notificationService: NotificationService,
    options?: SchedulerWorkerOptions,
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? 30000;
    this.batchSize = options?.batchSize ?? 10;
    this.projectionIntervalMs = options?.projectionIntervalMs ?? 12 * 60 * 60 * 1000; // 12 hours
  }

  /**
   * Starts the background scheduler loop.
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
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
      }
    } catch (err) {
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
    try {
      logger.info('Running rolling-window schedule projection across active guilds...');
      const result = await this.scheduleService.projectAllActiveGuildsRollingOccurrences(28);
      this.lastProjectionAt = now;
      if (result.failedGuilds && result.failedGuilds > 0) {
        logger.warn('Rolling-window schedule projection completed with partial failures', {
          guildsProcessed: result.guildsProcessed,
          totalGenerated: result.totalGenerated,
          failedGuilds: result.failedGuilds,
        });
      } else {
        logger.info('Completed rolling-window schedule projection', {
          guildsProcessed: result.guildsProcessed,
          totalGenerated: result.totalGenerated,
        });
      }
    } catch (err) {
      // Log error but do not crash worker; allow next tick to continue dispatching reminders
      logger.error('Error occurred during rolling-window schedule projection', err);
    } finally {
      this.isProjecting = false;
    }
  }
}
