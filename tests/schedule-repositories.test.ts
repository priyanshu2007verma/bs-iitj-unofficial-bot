import { describe, it, expect, vi } from 'vitest';
import type { Pool } from 'pg';
import { ScheduleRepository } from '../src/scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';

describe('Schedule and Reminder Repositories (Parameterized SQL)', () => {
  it('creates an academic event with parameterized query and default lead times', async () => {
    const mockClient = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            id: 'mock-evt-1',
            guild_id: 'guild-1',
            subject_id: 'sub-1',
            title: 'Linear Algebra Lecture',
            description: null,
            event_type: 'lecture',
            is_recurring: false,
            recurrence_rule: null,
            start_time: '2026-10-15T04:30:00.000Z',
            end_time: '2026-10-15T05:30:00.000Z',
            location: 'Hall A',
            meet_url: null,
            lead_time_minutes: [1440, 60],
            is_active: true,
            created_by: 'user-1',
            created_at: '2026-10-11T00:00:00.000Z',
            updated_at: '2026-10-11T00:00:00.000Z',
          },
        ],
        rowCount: 1,
      }),
    };

    const repo = new ScheduleRepository(mockClient as unknown as Pool);
    const event = await repo.createEvent({
      guild_id: 'guild-1',
      subject_id: 'sub-1',
      title: 'Linear Algebra Lecture',
      event_type: 'lecture',
      is_recurring: false,
      start_time: new Date('2026-10-15T04:30:00.000Z'),
      end_time: new Date('2026-10-15T05:30:00.000Z'),
      location: 'Hall A',
      created_by: 'user-1',
    });

    expect(mockClient.query).toHaveBeenCalledTimes(1);
    const queryText = mockClient.query.mock.calls[0][0];
    const queryParams = mockClient.query.mock.calls[0][1];

    expect(queryText).toContain('INSERT INTO academic_events');
    expect(queryParams[0]).toBe('guild-1');
    expect(queryParams[2]).toBe('Linear Algebra Lecture');
    expect(event.lead_time_minutes).toEqual([1440, 60]);
  });

  it('claims pending jobs within a transaction with FOR UPDATE SKIP LOCKED', async () => {
    const queryMock = vi.fn();
    queryMock.mockResolvedValueOnce({ command: 'BEGIN' });
    queryMock.mockResolvedValueOnce({
      rows: [
        {
          id: 'job-1',
          guild_id: 'guild-1',
          event_id: 'evt-1',
          occurrence_id: 'occ-1',
          lead_time_minutes: 60,
          scheduled_for: '2026-10-15T03:30:00.000Z',
          status: 'pending',
          attempts: 0,
          max_attempts: 3,
          channel_delivery_status: 'pending',
          channel_message_id: null,
          error_message: null,
          locked_at: null,
          processed_at: null,
          created_at: '2026-10-11T00:00:00.000Z',
          event_title: 'Linear Algebra Lecture',
          event_type: 'lecture',
          subject_code: 'LANA',
          subject_name: 'Linear Algebra',
          occurrence_start_time: '2026-10-15T04:30:00.000Z',
          occurrence_end_time: '2026-10-15T05:30:00.000Z',
          occurrence_location: 'Hall A',
          occurrence_meet_url: null,
          occurrence_status: 'scheduled',
        },
      ],
      rowCount: 1,
    });
    queryMock.mockResolvedValueOnce({ command: 'UPDATE' });
    queryMock.mockResolvedValueOnce({ command: 'COMMIT' });

    const mockPool = {
      connect: vi.fn().mockResolvedValue({
        query: queryMock,
        release: vi.fn(),
      }),
    };

    const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
    const claimed = await reminderRepo.claimDueJobs(10);

    expect(claimed.length).toBe(1);
    expect(claimed[0].id).toBe('job-1');
    expect(claimed[0].status).toBe('processing');

    const selectCall = queryMock.mock.calls[1][0];
    expect(selectCall).toContain('FOR UPDATE OF j SKIP LOCKED');
    expect(selectCall).toContain(
      'COALESCE(o.location, o.venue, e.location, e.venue) as occurrence_location',
    );
    expect(selectCall).toContain('COALESCE(o.meet_url, e.meet_url) as occurrence_meet_url');
    expect(selectCall).toContain('AND e.is_active = TRUE');
    expect(claimed[0].occurrence_location).toBe('Hall A');

    const updateCall = queryMock.mock.calls[2][0];
    expect(updateCall).toContain("status = 'processing'");
    expect(updateCall).toContain('locked_at = NOW()');
    expect(updateCall).toContain('last_attempt_at = NOW()');
    expect(updateCall).toContain('attempts = attempts + 1');
  });

  it('recovers stale jobs by resetting status, computing backoff, and clearing locked_at to NULL', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 2 }),
    };

    const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
    const recoveredCount = await reminderRepo.recoverStaleJobs(5);

    expect(recoveredCount).toBe(2);
    expect(mockPool.query).toHaveBeenCalledTimes(1);

    const [queryText, queryParams] = mockPool.query.mock.calls[0];
    expect(queryText).toContain("WHERE status = 'processing'");
    expect(queryText).toContain('locked_at = NULL');
    expect(queryText).toContain("error_message = 'Recovered from stale locked state'");
    expect(queryText).toContain(
      "status = CASE \n            WHEN attempts >= max_attempts THEN 'failed'",
    );
    expect(queryText).toContain('retry_after = CASE');
    expect(queryText).toContain("locked_at < NOW() - ($1 || ' minutes')::interval");
    expect(queryParams).toEqual([5]);
  });

  it('finalizes job execution by clearing locked_at and setting processed_at', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 1 }),
    };

    const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
    await reminderRepo.finalizeJob('job-123', {
      status: 'completed',
      channelDeliveryStatus: 'delivered',
      channelMessageId: 'msg-456',
    });

    expect(mockPool.query).toHaveBeenCalledTimes(1);
    const [queryText, queryParams] = mockPool.query.mock.calls[0];

    expect(queryText).toContain('locked_at = NULL');
    expect(queryText).toContain(
      "processed_at = CASE WHEN $1 IN ('completed', 'failed') THEN NOW() ELSE NULL END",
    );
    expect(queryText).toContain('status = $1');
    expect(queryText).toContain('channel_delivery_status = $2');
    expect(queryParams[0]).toBe('completed');
    expect(queryParams[1]).toBe('delivered');
    expect(queryParams[2]).toBe('msg-456');
    expect(queryParams[5]).toBe('job-123');
  });

  it('updates member DM preference correctly', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 1 }),
    };

    const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
    await reminderRepo.setMemberPreference('guild-1', 'user-123', false);

    expect(mockPool.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO member_notification_preferences'),
      ['guild-1', 'user-123', false],
    );
  });
});
