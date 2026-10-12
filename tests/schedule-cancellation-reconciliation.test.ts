import { describe, it, expect, vi } from 'vitest';
import { ScheduleService } from '../src/scheduling/services/schedule.service.js';
import { SchedulerWorker } from '../src/scheduling/worker.js';
import type { NotificationService } from '../src/scheduling/services/notification.service.js';

import type { Pool } from 'pg';
import type { ScheduleRepository } from '../src/scheduling/repositories/schedule.repository.js';
import type { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import type { AnnouncementService } from '../src/announcements/services/announcement.service.js';

describe('Schedule Cancellation and Job Reconciliation', () => {
  it('cancels an entire event series and cancels all pending/processing reminder jobs in PostgreSQL', async () => {
    const mockScheduleRepo = {
      getEventById: vi.fn().mockResolvedValue({ id: 'evt-1', title: 'BDA Class' }),
      cancelEventSeries: vi.fn().mockResolvedValue(true),
      getOccurrenceByEventAndDate: vi.fn(),
      updateOccurrenceStatus: vi.fn(),
    };

    const mockReminderRepo = {
      cancelPendingJobsForEvent: vi.fn().mockResolvedValue(4),
      cancelPendingJobsForOccurrence: vi.fn().mockResolvedValue(0),
    };

    const scheduleService = new ScheduleService(
      {} as unknown as Pool,
      mockScheduleRepo as unknown as ScheduleRepository,
      mockReminderRepo as unknown as ReminderRepository,
    );

    const result = await scheduleService.cancelSchedule('guild-1', 'evt-1');

    expect(result.cancelledSeries).toBe(true);
    expect(mockScheduleRepo.cancelEventSeries).toHaveBeenCalledWith('guild-1', 'evt-1');
    expect(mockReminderRepo.cancelPendingJobsForEvent).toHaveBeenCalledWith('evt-1');
  });

  it('cancels a single occurrence and cancels only that occurrences pending reminder jobs', async () => {
    const mockScheduleRepo = {
      getEventById: vi.fn().mockResolvedValue({ id: 'evt-1', title: 'BDA Class' }),
      getOccurrenceByEventAndDate: vi
        .fn()
        .mockResolvedValue({ id: 'occ-1', occurrence_date: '2026-10-20' }),
      updateOccurrenceStatus: vi.fn().mockResolvedValue({ id: 'occ-1', status: 'cancelled' }),
      cancelEventSeries: vi.fn(),
    };

    const mockReminderRepo = {
      cancelPendingJobsForOccurrence: vi.fn().mockResolvedValue(2),
      cancelPendingJobsForEvent: vi.fn(),
    };

    const scheduleService = new ScheduleService(
      {} as unknown as Pool,
      mockScheduleRepo as unknown as ScheduleRepository,
      mockReminderRepo as unknown as ReminderRepository,
    );

    const result = await scheduleService.cancelSchedule(
      'guild-1',
      'evt-1',
      '2026-10-20',
      'Holiday',
    );

    expect(result.cancelledOccurrence).toBe(true);
    expect(mockScheduleRepo.updateOccurrenceStatus).toHaveBeenCalledWith(
      'guild-1',
      'occ-1',
      'cancelled',
      'Holiday',
    );
    expect(mockReminderRepo.cancelPendingJobsForOccurrence).toHaveBeenCalledWith('occ-1');
    expect(mockReminderRepo.cancelPendingJobsForEvent).not.toHaveBeenCalled();
  });

  it('delegates to ReminderRepository.createReminderJobsForOccurrence during recurring occurrence generation', async () => {
    const mockClient = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
          return Promise.resolve({ command: sql });
        }
        return Promise.resolve({ rows: [], rowCount: 1 });
      }),
      release: vi.fn(),
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    };

    const baseEvent = {
      id: 'evt-rec-1',
      guild_id: 'guild-1',
      title: 'Weekly Lecture',
      is_recurring: true,
      recurrence_rule: {
        frequency: 'weekly' as const,
        daysOfWeek: [new Date().getUTCDay()],
        interval: 1,
        time: '10:00',
        durationMinutes: 60,
      },
      start_time: new Date(),
      end_time: new Date(Date.now() + 60 * 60 * 1000),
      lead_time_minutes: [1440, 60],
      is_active: true,
      created_by: 'user-1',
      created_at: new Date(),
      updated_at: new Date(),
    };

    const mockScheduleRepo = {
      createEvent: vi.fn().mockResolvedValue(baseEvent),
      createOccurrenceIfNotExists: vi
        .fn()
        .mockResolvedValue({ id: 'occ-1', occurrence_date: '2026-10-15' }),
      getActiveEvents: vi.fn().mockResolvedValue([baseEvent]),
    };

    const mockReminderRepo = {
      createReminderJobsForOccurrence: vi.fn().mockResolvedValue(1),
    };

    const scheduleService = new ScheduleService(
      mockPool as unknown as Pool,
      mockScheduleRepo as unknown as ScheduleRepository,
      mockReminderRepo as unknown as ReminderRepository,
    );

    // Test createEvent calls createReminderJobsForOccurrence
    const createRes = await scheduleService.createEvent({
      guild_id: 'guild-1',
      title: 'Weekly Lecture',
      is_recurring: true,
      start_time: new Date(),
      end_time: new Date(Date.now() + 60 * 60 * 1000),
      created_by: 'user-1',
      event_type: 'lecture',
    });

    expect(createRes.event.id).toBe('evt-rec-1');
    expect(mockReminderRepo.createReminderJobsForOccurrence).toHaveBeenCalled();

    // Test projectRollingOccurrences also calls createReminderJobsForOccurrence
    mockReminderRepo.createReminderJobsForOccurrence.mockClear();
    await scheduleService.projectRollingOccurrences('guild-1', 28);
    expect(mockReminderRepo.createReminderJobsForOccurrence).toHaveBeenCalled();
  });

  it('rolls back transaction cleanly when event creation fails, preventing partial records', async () => {
    const mockClient = {
      query: vi.fn().mockImplementation((sql: string) => {
        if (sql === 'BEGIN' || sql === 'ROLLBACK') {
          return Promise.resolve({ command: sql });
        }
        if (sql.includes('INSERT INTO academic_events')) {
          return Promise.reject(
            new Error('null value in column "creator_id" violates not-null constraint'),
          );
        }
        return Promise.resolve({ rows: [], rowCount: 1 });
      }),
      release: vi.fn(),
    };

    const mockPool = {
      connect: vi.fn().mockResolvedValue(mockClient),
    };

    const mockScheduleRepo = {
      createEvent: vi
        .fn()
        .mockRejectedValue(
          new Error('null value in column "creator_id" violates not-null constraint'),
        ),
      createOccurrenceIfNotExists: vi.fn(),
    };

    const mockReminderRepo = {
      createReminderJobsForOccurrence: vi.fn(),
    };

    const scheduleService = new ScheduleService(
      mockPool as unknown as Pool,
      mockScheduleRepo as unknown as ScheduleRepository,
      mockReminderRepo as unknown as ReminderRepository,
    );

    await expect(
      scheduleService.createEvent({
        guild_id: 'guild-1',
        title: 'Failing Lecture',
        is_recurring: false,
        start_time: new Date(),
        end_time: new Date(Date.now() + 60 * 60 * 1000),
        created_by: 'user-1',
        event_type: 'lecture',
      }),
    ).rejects.toThrowError(/creator_id/);

    expect(mockScheduleRepo.createOccurrenceIfNotExists).not.toHaveBeenCalled();
    expect(mockReminderRepo.createReminderJobsForOccurrence).not.toHaveBeenCalled();
    expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClient.release).toHaveBeenCalled();
  });

  describe('Rolling-Window Projection Service & Worker Extension', () => {
    it('discovers all distinct guilds with active events and extends their rolling window', async () => {
      const mockScheduleRepo = {
        getDistinctGuildIdsWithActiveEvents: vi
          .fn()
          .mockResolvedValue(['guild-alpha', 'guild-beta']),
        getActiveEvents: vi.fn().mockImplementation((guildId: string) => {
          return Promise.resolve([
            {
              id: `evt-${guildId}`,
              guild_id: guildId,
              title: 'Class',
              is_recurring: false,
              start_time: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
              end_time: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000 + 3600000),
              lead_time_minutes: [60],
            },
          ]);
        }),
        createOccurrenceIfNotExists: vi
          .fn()
          .mockResolvedValue({ id: 'occ-1', occurrence_date: '2026-10-18' }),
      };

      const mockReminderRepo = {
        createReminderJobsForOccurrence: vi.fn().mockResolvedValue(1),
      };

      const scheduleService = new ScheduleService(
        {} as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const result = await scheduleService.projectAllActiveGuildsRollingOccurrences(28);

      expect(mockScheduleRepo.getDistinctGuildIdsWithActiveEvents).toHaveBeenCalledTimes(1);
      expect(result.guildsProcessed).toBe(2);
      expect(result.totalGenerated).toBe(2);
      expect(result.failedGuilds).toBe(0);
    });

    it('isolates single guild projection failure, continuing for remaining guilds and aggregating accurately', async () => {
      const mockScheduleRepo = {
        getDistinctGuildIdsWithActiveEvents: vi
          .fn()
          .mockResolvedValue(['guild-failing', 'guild-healthy']),
        getActiveEvents: vi.fn().mockImplementation((guildId: string) => {
          if (guildId === 'guild-failing') {
            return Promise.reject(new Error('Corrupted recurrence rule in guild-failing'));
          }
          return Promise.resolve([
            {
              id: `evt-${guildId}`,
              guild_id: guildId,
              title: 'Class',
              is_recurring: false,
              start_time: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
              end_time: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000 + 3600000),
              lead_time_minutes: [60],
            },
          ]);
        }),
        createOccurrenceIfNotExists: vi
          .fn()
          .mockResolvedValue({ id: 'occ-1', occurrence_date: '2026-10-18' }),
      };

      const mockReminderRepo = {
        createReminderJobsForOccurrence: vi.fn().mockResolvedValue(1),
      };

      const scheduleService = new ScheduleService(
        {} as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const result = await scheduleService.projectAllActiveGuildsRollingOccurrences(28);

      // Guild-failing failed, but guild-healthy succeeded!
      expect(result.guildsProcessed).toBe(1);
      expect(result.failedGuilds).toBe(1);
      expect(result.totalGenerated).toBe(1);
    });

    it('retries projection on next tick when projection fails and does not advance interval', async () => {
      const mockReminderRepo = {
        recoverStaleJobs: vi.fn().mockResolvedValue(0),
        claimDueJobs: vi.fn().mockResolvedValue([]),
      };

      const mockScheduleService = {
        projectAllActiveGuildsRollingOccurrences: vi
          .fn()
          .mockRejectedValueOnce(new Error('Database connectivity glitch'))
          .mockResolvedValueOnce({ guildsProcessed: 1, totalGenerated: 5 }),
      };

      const mockNotificationService = {
        processJob: vi.fn(),
      };

      const worker = new SchedulerWorker(
        mockReminderRepo as unknown as ReminderRepository,
        mockScheduleService as unknown as ScheduleService,
        mockNotificationService as unknown as NotificationService,
        {
          pollIntervalMs: 30000,
          projectionIntervalMs: 12 * 60 * 60 * 1000, // 12 hours
        },
      );

      // Start worker (which sets isRunning = true and executes initial tick)
      worker.start();
      // Allow the immediate async tick cycle to complete
      await new Promise((res) => setTimeout(res, 50));

      expect(mockScheduleService.projectAllActiveGuildsRollingOccurrences).toHaveBeenCalledTimes(1);
      expect(mockReminderRepo.claimDueJobs).toHaveBeenCalledTimes(1);

      // 2. Tick 2: because tick 1 failed, lastProjectionAt was not updated; tick 2 retries projection!
      await worker.tick();
      expect(mockScheduleService.projectAllActiveGuildsRollingOccurrences).toHaveBeenCalledTimes(2);
      expect(mockReminderRepo.claimDueJobs).toHaveBeenCalledTimes(2);

      // 3. Tick 3: now that tick 2 succeeded, subsequent tick respects the 12-hour interval and skips projection
      await worker.tick();
      expect(mockScheduleService.projectAllActiveGuildsRollingOccurrences).toHaveBeenCalledTimes(2); // Still 2, skipped on tick 3
      expect(mockReminderRepo.claimDueJobs).toHaveBeenCalledTimes(3); // Normal reminder processing continues!

      await worker.stop();
    });

    it('tracks comprehensive operational state during successful ticks, failed ticks, and lifecycle transitions', async () => {
      const mockReminderRepo = {
        recoverStaleJobs: vi.fn().mockResolvedValue(1),
        claimDueJobs: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'job-1' }])
          .mockRejectedValueOnce(new Error('Database deadlock during claimDueJobs'))
          .mockResolvedValueOnce([]),
      };

      const mockScheduleService = {
        projectAllActiveGuildsRollingOccurrences: vi.fn().mockResolvedValue({
          guildsProcessed: 2,
          totalGenerated: 10,
          failedGuilds: 0,
        }),
      };

      const mockNotificationService = {
        processJob: vi.fn().mockResolvedValue(undefined),
      };

      const worker = new SchedulerWorker(
        mockReminderRepo as unknown as ReminderRepository,
        mockScheduleService as unknown as ScheduleService,
        mockNotificationService as unknown as NotificationService,
        {
          pollIntervalMs: 30000,
          projectionIntervalMs: 12 * 60 * 60 * 1000,
        },
      );

      // 1. Initial stopped state before start
      const initialStatus = worker.getStatus();
      expect(initialStatus.isRunning).toBe(false);
      expect(initialStatus.isProcessing).toBe(false);
      expect(initialStatus.startedAt).toBeNull();
      expect(initialStatus.stoppedAt).toBeNull();
      expect(initialStatus.lastSuccessfulTickAt).toBeNull();
      expect(initialStatus.lastTickError).toBeNull();

      // 2. Start worker and await initial tick
      worker.start();
      await new Promise((res) => setTimeout(res, 50));

      const runningStatus = worker.getStatus();
      expect(runningStatus.isRunning).toBe(true);
      expect(runningStatus.startedAt).toBeInstanceOf(Date);
      expect(runningStatus.lastSuccessfulTickAt).toBeInstanceOf(Date);
      expect(runningStatus.lastTickError).toBeNull();
      expect(runningStatus.consecutiveTickErrors).toBe(0);
      expect(runningStatus.jobsProcessedLastTick).toBe(1);
      expect(runningStatus.totalJobsProcessed).toBe(1);
      expect(runningStatus.projection.lastSuccessAt).toBeInstanceOf(Date);
      expect(runningStatus.projection.guildsProcessed).toBe(2);
      expect(runningStatus.projection.totalGenerated).toBe(10);
      expect(runningStatus.projection.failedGuilds).toBe(0);

      // 3. Trigger tick that fails (claimDueJobs throws)
      await worker.tick();
      const failedStatus = worker.getStatus();
      expect(failedStatus.isRunning).toBe(true);
      expect(failedStatus.lastTickError).toContain('Database deadlock during claimDueJobs');
      expect(failedStatus.lastTickErrorAt).toBeInstanceOf(Date);
      expect(failedStatus.consecutiveTickErrors).toBe(1);

      // 4. Trigger recovery tick that succeeds
      await worker.tick();
      const recoveredStatus = worker.getStatus();
      expect(recoveredStatus.consecutiveTickErrors).toBe(0);
      expect(recoveredStatus.lastSuccessfulTickAt).toBeInstanceOf(Date);
      // lastSuccessfulTickAt is newer than the error
      expect(recoveredStatus.lastSuccessfulTickAt!.getTime()).toBeGreaterThanOrEqual(
        failedStatus.lastTickErrorAt!.getTime(),
      );

      // 5. Gracefully stop worker
      await worker.stop();
      const stoppedStatus = worker.getStatus();
      expect(stoppedStatus.isRunning).toBe(false);
      expect(stoppedStatus.stoppedAt).toBeInstanceOf(Date);
    });

    it('records partial projection failure metrics accurately without crashing tick', async () => {
      const mockReminderRepo = {
        recoverStaleJobs: vi.fn().mockResolvedValue(0),
        claimDueJobs: vi.fn().mockResolvedValue([]),
      };

      const mockScheduleService = {
        projectAllActiveGuildsRollingOccurrences: vi.fn().mockResolvedValue({
          guildsProcessed: 1,
          totalGenerated: 4,
          failedGuilds: 1,
        }),
      };

      const mockNotificationService = {
        processJob: vi.fn(),
      };

      const worker = new SchedulerWorker(
        mockReminderRepo as unknown as ReminderRepository,
        mockScheduleService as unknown as ScheduleService,
        mockNotificationService as unknown as NotificationService,
        {
          pollIntervalMs: 30000,
          projectionIntervalMs: 12 * 60 * 60 * 1000,
        },
      );

      worker.start();
      await new Promise((res) => setTimeout(res, 50));

      const status = worker.getStatus();
      expect(status.projection.failedGuilds).toBe(1);
      expect(status.projection.guildsProcessed).toBe(1);
      expect(status.projection.totalGenerated).toBe(4);
      expect(status.projection.lastError).toContain(
        'Partial failure: 1 guild(s) failed projection',
      );

      await worker.stop();
    });

    it('invokes AnnouncementService.tick() during worker cycle and isolates announcement failures from reminder processing', async () => {
      const mockReminderRepo = {
        recoverStaleJobs: vi.fn().mockResolvedValue(0),
        claimDueJobs: vi.fn().mockResolvedValue([
          {
            id: 'job-1',
            guild_id: 'guild-1',
            event_id: 'evt-1',
            occurrence_id: 'occ-1',
          },
        ]),
      };

      const mockScheduleService = {
        projectAllActiveGuildsRollingOccurrences: vi.fn().mockResolvedValue({
          guildsProcessed: 1,
          totalGenerated: 1,
        }),
      };

      const mockNotificationService = {
        processJob: vi.fn().mockResolvedValue(undefined),
      };

      const mockAnnouncementService = {
        tick: vi.fn().mockRejectedValue(new Error('Simulated announcement error')),
      };

      const worker = new SchedulerWorker(
        mockReminderRepo as unknown as ReminderRepository,
        mockScheduleService as unknown as ScheduleService,
        mockNotificationService as unknown as NotificationService,
        mockAnnouncementService as unknown as AnnouncementService,
        {
          pollIntervalMs: 30000,
        },
      );

      // Explicitly set running and invoke tick directly
      (worker as unknown as { isRunning: boolean }).isRunning = true;
      await worker.tick();

      // Academic reminder delivery still processed completely despite announcement error
      expect(mockNotificationService.processJob).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'job-1' }),
      );
      expect(mockAnnouncementService.tick).toHaveBeenCalledTimes(1);

      // Worker operational status remained successful for academic reminders
      const status = worker.getStatus();
      expect(status.lastSuccessfulTickAt).toBeInstanceOf(Date);
      expect(status.jobsProcessedLastTick).toBe(1);

      await worker.stop();
    });
  });
});
