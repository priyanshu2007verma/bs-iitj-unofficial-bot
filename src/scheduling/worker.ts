import { ReminderRepository } from './repositories/reminder.repository.js';
import { ScheduleService } from './services/schedule.service.js';
import { NotificationService } from './services/notification.service.js';
import { logger } from '../shared/logger.js';

export interface SchedulerWorkerOptions {
  pollIntervalMs?: number; // default: 30000 (30s)
  batchSize?: number; // default: 10
}

export class SchedulerWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunning: boolean = false;
  private isProcessing: boolean = false;
  private pollIntervalMs: number;
  private batchSize: number;

  constructor(
    private readonly reminderRepo: ReminderRepository,
    readonly scheduleService: ScheduleService,
    private readonly notificationService: NotificationService,
    options?: SchedulerWorkerOptions,
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? 30000;
    this.batchSize = options?.batchSize ?? 10;
  }

  /**
   * Starts the background scheduler loop.
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    logger.info('Starting Academic Scheduler Worker...', { intervalMs: this.pollIntervalMs });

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

    // Wait if a tick is currently processing
    let checks = 0;
    while (this.isProcessing && checks < 20) {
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
      // 1. Stale job recovery
      const recovered = await this.reminderRepo.recoverStaleJobs(5);
      if (recovered > 0) {
        logger.warn('Recovered stale reminder jobs', { recoveredCount: recovered });
      }

      // 2. Claim due jobs using atomic FOR UPDATE SKIP LOCKED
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
}
