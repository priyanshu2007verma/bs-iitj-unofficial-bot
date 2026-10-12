import { describe, it, expect, vi } from 'vitest';
import { ScheduleService } from '../src/scheduling/services/schedule.service.js';

import type { Pool } from 'pg';
import type { ScheduleRepository } from '../src/scheduling/repositories/schedule.repository.js';
import type { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';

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
});
