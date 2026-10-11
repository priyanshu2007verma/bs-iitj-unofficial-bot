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
});
