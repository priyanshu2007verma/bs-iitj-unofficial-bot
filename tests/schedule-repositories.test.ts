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
    expect(queryText).toContain('creator_id');
    expect(queryText).toContain('created_by');
    expect(queryText).toContain('target_role_id');
    expect(queryParams[0]).toBe('guild-1');
    expect(queryParams[2]).toBe('Linear Algebra Lecture');
    expect(queryParams[12]).toBeNull(); // target_role_id defaulted to null
    expect(queryParams[13]).toBe('user-1'); // created_by mapped to $14
    expect(event.created_by).toBe('user-1');
    expect(event.lead_time_minutes).toEqual([1440, 60]);
  });

  it('creates an event occurrence with title and venue populated, using ON CONFLICT DO UPDATE', async () => {
    const mockClient = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            id: 'mock-occ-1',
            event_id: 'mock-evt-1',
            guild_id: 'guild-1',
            occurrence_date: '2026-10-15',
            start_time: '2026-10-15T04:30:00.000Z',
            end_time: '2026-10-15T05:30:00.000Z',
            title: 'Linear Algebra Lecture',
            description: 'Week 1',
            location: 'Hall A',
            meet_url: null,
            status: 'scheduled',
            created_at: '2026-10-11T00:00:00.000Z',
            updated_at: '2026-10-11T00:00:00.000Z',
          },
        ],
        rowCount: 1,
      }),
    };

    const repo = new ScheduleRepository(mockClient as unknown as Pool);
    const occ = await repo.createOccurrenceIfNotExists({
      event_id: 'mock-evt-1',
      guild_id: 'guild-1',
      occurrence_date: '2026-10-15',
      start_time: new Date('2026-10-15T04:30:00.000Z'),
      end_time: new Date('2026-10-15T05:30:00.000Z'),
      title: 'Linear Algebra Lecture',
      description: 'Week 1',
      location: 'Hall A',
      meet_url: null,
    });

    expect(mockClient.query).toHaveBeenCalledTimes(1);
    const queryText = mockClient.query.mock.calls[0][0];
    const queryParams = mockClient.query.mock.calls[0][1];

    expect(queryText).toContain('INSERT INTO event_occurrences');
    expect(queryText).toContain('title');
    expect(queryText).toContain('venue');
    expect(queryText).toContain('COALESCE($6, (SELECT title FROM academic_events WHERE id = $1))');
    expect(queryText).toContain('ON CONFLICT (event_id, occurrence_date)');

    // Explicit verification of all 10 positional parameters:
    expect(queryParams.length).toBe(10);
    expect(queryParams[0]).toBe('mock-evt-1'); // $1: event_id
    expect(queryParams[1]).toBe('guild-1'); // $2: guild_id
    expect(queryParams[2]).toBe('2026-10-15'); // $3: occurrence_date
    expect(queryParams[3]).toEqual(new Date('2026-10-15T04:30:00.000Z')); // $4: start_time
    expect(queryParams[4]).toEqual(new Date('2026-10-15T05:30:00.000Z')); // $5: end_time
    expect(queryParams[5]).toBe('Linear Algebra Lecture'); // $6: title
    expect(queryParams[6]).toBe('Week 1'); // $7: description
    expect(queryParams[7]).toBe('Hall A'); // $8: venue
    expect(queryParams[8]).toBe('Hall A'); // $9: location
    expect(queryParams[9]).toBeNull(); // $10: meet_url

    expect(occ.title).toBe('Linear Algebra Lecture');
  });

  it('correctly maps null title parameter to allow SQL fallback to parent academic_events title', async () => {
    const mockClient = {
      query: vi.fn().mockResolvedValue({
        rows: [
          {
            id: 'mock-occ-2',
            event_id: 'mock-evt-1',
            guild_id: 'guild-1',
            occurrence_date: '2026-10-16',
            start_time: '2026-10-16T04:30:00.000Z',
            end_time: '2026-10-16T05:30:00.000Z',
            title: 'Parent Event Title',
            description: null,
            location: 'Room 202',
            meet_url: 'https://meet.google.com/abc',
            status: 'scheduled',
            created_at: '2026-10-11T00:00:00.000Z',
            updated_at: '2026-10-11T00:00:00.000Z',
          },
        ],
        rowCount: 1,
      }),
    };

    const repo = new ScheduleRepository(mockClient as unknown as Pool);
    const occ = await repo.createOccurrenceIfNotExists({
      event_id: 'mock-evt-1',
      guild_id: 'guild-1',
      occurrence_date: '2026-10-16',
      start_time: new Date('2026-10-16T04:30:00.000Z'),
      end_time: new Date('2026-10-16T05:30:00.000Z'),
      // title omitted/undefined
      location: 'Room 202',
      meet_url: 'https://meet.google.com/abc',
    });

    expect(mockClient.query).toHaveBeenCalledTimes(1);
    const queryParams = mockClient.query.mock.calls[0][1];
    expect(queryParams.length).toBe(10);
    expect(queryParams[0]).toBe('mock-evt-1'); // $1: event_id for subquery
    expect(queryParams[5]).toBeNull(); // $6: title is null, allowing subquery fallback
    expect(queryParams[6]).toBeNull(); // $7: description
    expect(queryParams[7]).toBe('Room 202'); // $8: venue
    expect(queryParams[8]).toBe('Room 202'); // $9: location
    expect(queryParams[9]).toBe('https://meet.google.com/abc'); // $10: meet_url
    expect(occ.title).toBe('Parent Event Title');
  });

  it('claims pending jobs within a transaction with FOR UPDATE SKIP LOCKED and suppresses stale overdue jobs', async () => {
    const queryMock = vi.fn();
    queryMock.mockResolvedValueOnce({ command: 'BEGIN' });
    queryMock.mockResolvedValueOnce({ command: 'UPDATE', rowCount: 0 }); // cancelOverduePendingJobs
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

    // cancelOverduePendingJobs reconciliation query executed first
    const overdueCall = queryMock.mock.calls[1][0];
    expect(overdueCall).toContain("status = 'cancelled'");
    expect(overdueCall).toContain('o.start_time <= NOW()');

    // claim query checks o.start_time > NOW()
    const selectCall = queryMock.mock.calls[2][0];
    expect(selectCall).toContain('FOR UPDATE OF j SKIP LOCKED');
    expect(selectCall).toContain(
      'COALESCE(o.location, o.venue, e.location, e.venue) as occurrence_location',
    );
    expect(selectCall).toContain('COALESCE(o.meet_url, e.meet_url) as occurrence_meet_url');
    expect(selectCall).toContain('AND e.is_active = TRUE');
    expect(selectCall).toContain('AND o.start_time > NOW()');
    expect(claimed[0].occurrence_location).toBe('Hall A');

    const updateCall = queryMock.mock.calls[3][0];
    expect(updateCall).toContain("status = 'processing'");
    expect(updateCall).toContain('locked_at = NOW()');
    expect(updateCall).toContain('last_attempt_at = NOW()');
    expect(updateCall).toContain('attempts = attempts + 1');
  });

  it('cancelOverduePendingJobs cancels jobs whose occurrence start time has already passed', async () => {
    const mockPool = {
      query: vi.fn().mockResolvedValue({ rowCount: 3 }),
    };

    const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
    const cancelledCount = await reminderRepo.cancelOverduePendingJobs();

    expect(cancelledCount).toBe(3);
    expect(mockPool.query).toHaveBeenCalledTimes(1);
    const query = mockPool.query.mock.calls[0][0];
    expect(query).toContain("status = 'cancelled'");
    expect(query).toContain("channel_delivery_status = 'cancelled'");
    expect(query).toContain('Occurrence start time passed before delivery');
    expect(query).toContain('o.start_time <= NOW()');
    expect(query).toContain('j.scheduled_for <= NOW()');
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

  describe('recordMemberDmDelivery (Canonical sent_at Schema Compatibility)', () => {
    it('uses canonical sent_at column and sets sent_at on delivered status', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
      await reminderRepo.recordMemberDmDelivery({
        job_id: 'job-123',
        guild_id: 'guild-456',
        user_id: 'user-789',
        status: 'delivered',
      });

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];

      // Verifies canonical sent_at is used and delivered_at is NOT used
      expect(sql).toContain('sent_at');
      expect(sql).not.toContain('delivered_at');
      expect(sql).toContain("CASE WHEN $4 IN ('delivered', 'sent') THEN NOW() ELSE NULL END");
      expect(sql).toContain('ON CONFLICT (job_id, user_id)');
      expect(sql).toContain('sent_at = EXCLUDED.sent_at');
      expect(sql).toContain('attempts = reminder_dm_deliveries.attempts + 1');
      expect(sql).toContain('updated_at = NOW()');

      expect(params).toEqual(['job-123', 'guild-456', 'user-789', 'delivered', null]);
    });

    it('records failed DM delivery without setting sent_at', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
      await reminderRepo.recordMemberDmDelivery({
        job_id: 'job-123',
        guild_id: 'guild-456',
        user_id: 'user-789',
        status: 'failed',
        error_message: 'Cannot send messages to this user (50007)',
      });

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];

      expect(sql).toContain('sent_at');
      expect(sql).not.toContain('delivered_at');
      expect(params).toEqual([
        'job-123',
        'guild-456',
        'user-789',
        'failed',
        'Cannot send messages to this user (50007)',
      ]);
    });

    it('handles repeated upserts via ON CONFLICT (job_id, user_id)', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
      await reminderRepo.recordMemberDmDelivery({
        job_id: 'job-123',
        guild_id: 'guild-456',
        user_id: 'user-789',
        status: 'opted_out',
      });

      const [sql] = mockPool.query.mock.calls[0];
      expect(sql).toContain('DO UPDATE SET');
      expect(sql).toContain('status = EXCLUDED.status');
      expect(sql).toContain('attempts = reminder_dm_deliveries.attempts + 1');
    });
  });

  describe('Missed-Reminder Policy & Overdue Prevention', () => {
    it('executes parameterized INSERT with WHERE $5 > NOW() to skip past reminders', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 1 }),
      };

      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
      const startTime = new Date(Date.now() + 48 * 60 * 60 * 1000); // 48 hours in future

      const insertedCount = await reminderRepo.createReminderJobsForOccurrence({
        guild_id: 'guild-1',
        event_id: 'evt-1',
        occurrence_id: 'occ-1',
        start_time: startTime,
        lead_time_minutes: [1440, 60],
      });

      expect(insertedCount).toBe(2);
      expect(mockPool.query).toHaveBeenCalledTimes(2);

      // Verify the query enforces the WHERE condition against database NOW()
      const firstCallSql = mockPool.query.mock.calls[0][0];
      expect(firstCallSql).toContain("SELECT $1, $2, $3, $4, $5, 'pending', 'pending'");
      expect(firstCallSql).toContain('WHERE $5 > NOW()');
      expect(firstCallSql).toContain('ON CONFLICT (occurrence_id, lead_time_minutes) DO NOTHING');
    });

    it('correctly calculates scheduled_for for lead times and preserves future while skipping past', async () => {
      const queryMock = vi.fn();
      // For an event 70 minutes from now:
      // Lead 1440m: scheduled_for is ~1370m in the PAST -> database evaluates WHERE $5 > NOW() as false -> rowCount = 0
      queryMock.mockResolvedValueOnce({ rowCount: 0 });
      // Lead 60m: scheduled_for is 10m in the FUTURE -> database evaluates WHERE $5 > NOW() as true -> rowCount = 1
      queryMock.mockResolvedValueOnce({ rowCount: 1 });

      const mockPool = { query: queryMock };
      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);

      const baseNow = Date.now();
      const startTime = new Date(baseNow + 70 * 60 * 1000); // 70 minutes in future

      const insertedCount = await reminderRepo.createReminderJobsForOccurrence({
        guild_id: 'guild-1',
        event_id: 'evt-1',
        occurrence_id: 'occ-1',
        start_time: startTime,
        lead_time_minutes: [1440, 60],
      });

      expect(insertedCount).toBe(1);
      expect(queryMock).toHaveBeenCalledTimes(2);

      // Check first query: 1440 min lead time scheduled_for is in past
      const call1Params = queryMock.mock.calls[0][1];
      expect(call1Params[3]).toBe(1440);
      const scheduledFor1 = call1Params[4] as Date;
      expect(scheduledFor1.getTime()).toBeLessThan(baseNow);

      // Check second query: 60 min lead time scheduled_for is in future
      const call2Params = queryMock.mock.calls[1][1];
      expect(call2Params[3]).toBe(60);
      const scheduledFor2 = call2Params[4] as Date;
      expect(scheduledFor2.getTime()).toBeGreaterThan(baseNow);
    });

    it('skips both reminders for an event less than one hour in the future', async () => {
      const queryMock = vi.fn();
      // Both queries evaluate WHERE $5 > NOW() as false in DB -> rowCount = 0
      queryMock.mockResolvedValueOnce({ rowCount: 0 });
      queryMock.mockResolvedValueOnce({ rowCount: 0 });

      const mockPool = { query: queryMock };
      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);

      const baseNow = Date.now();
      const startTime = new Date(baseNow + 30 * 60 * 1000); // 30 minutes in future

      const insertedCount = await reminderRepo.createReminderJobsForOccurrence({
        guild_id: 'guild-1',
        event_id: 'evt-1',
        occurrence_id: 'occ-1',
        start_time: startTime,
        lead_time_minutes: [1440, 60],
      });

      expect(insertedCount).toBe(0);
      expect(queryMock).toHaveBeenCalledTimes(2);

      // Both scheduled_for timestamps were in the past
      const scheduledFor1 = queryMock.mock.calls[0][1][4] as Date;
      const scheduledFor2 = queryMock.mock.calls[1][1][4] as Date;
      expect(scheduledFor1.getTime()).toBeLessThan(baseNow);
      expect(scheduledFor2.getTime()).toBeLessThan(baseNow);
    });

    it('handles idempotent duplicate generation via ON CONFLICT DO NOTHING without inserting duplicates', async () => {
      const queryMock = vi.fn();
      // First generation: 1 inserted
      queryMock.mockResolvedValueOnce({ rowCount: 1 });
      // Second duplicate generation: conflict occurs in PostgreSQL -> rowCount = 0
      queryMock.mockResolvedValueOnce({ rowCount: 0 });

      const mockPool = { query: queryMock };
      const reminderRepo = new ReminderRepository(mockPool as unknown as Pool);

      const startTime = new Date(Date.now() + 120 * 60 * 1000); // 2 hours in future

      const firstRun = await reminderRepo.createReminderJobsForOccurrence({
        guild_id: 'guild-1',
        event_id: 'evt-1',
        occurrence_id: 'occ-1',
        start_time: startTime,
        lead_time_minutes: [60],
      });
      expect(firstRun).toBe(1);

      const secondRun = await reminderRepo.createReminderJobsForOccurrence({
        guild_id: 'guild-1',
        event_id: 'evt-1',
        occurrence_id: 'occ-1',
        start_time: startTime,
        lead_time_minutes: [60],
      });
      expect(secondRun).toBe(0);
    });
  });

  describe('claimDueJobs SQL structure and alias safety', () => {
    it('executes atomic FOR UPDATE SKIP LOCKED query with correct event_occurrences joins and column aliases', async () => {
      const clientQueryMock = vi.fn();

      // BEGIN transaction
      clientQueryMock.mockResolvedValueOnce({ rowCount: 0 });
      // cancelOverduePendingJobs reconciliation
      clientQueryMock.mockResolvedValueOnce({ rowCount: 0 });
      // SELECT query
      clientQueryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'job-1',
            guild_id: 'guild-1',
            event_id: 'evt-1',
            occurrence_id: 'occ-1',
            lead_time_minutes: 60,
            scheduled_for: '2026-10-15T09:00:00.000Z',
            status: 'pending',
            attempts: 0,
            max_attempts: 3,
            channel_delivery_status: 'pending',
            channel_message_id: null,
            error_message: null,
            locked_at: null,
            processed_at: null,
            created_at: '2026-10-15T08:00:00.000Z',
            updated_at: '2026-10-15T08:00:00.000Z',
            event_title: 'Mathematics I',
            event_type: 'lecture',
            subject_code: 'MATH101',
            subject_name: 'Calculus',
            occurrence_start_time: '2026-10-15T10:00:00.000Z',
            occurrence_end_time: '2026-10-15T11:00:00.000Z',
            occurrence_location: 'Hall B',
            occurrence_meet_url: null,
            occurrence_status: 'scheduled',
          },
        ],
        rowCount: 1,
      });
      // UPDATE locked_at
      clientQueryMock.mockResolvedValueOnce({ rowCount: 1 });
      // COMMIT
      clientQueryMock.mockResolvedValueOnce({ rowCount: 0 });

      const mockClient = {
        query: clientQueryMock,
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const repo = new ReminderRepository(mockPool as unknown as Pool);
      const jobs = await repo.claimDueJobs(10);

      expect(jobs.length).toBe(1);
      expect(jobs[0].id).toBe('job-1');
      expect(jobs[0].event_title).toBe('Mathematics I');
      expect(jobs[0].occurrence_location).toBe('Hall B');

      // Verify the SELECT query SQL structure
      const selectCall = clientQueryMock.mock.calls[2];
      const selectSql = selectCall[0] as string;

      // 1. Table aliases
      expect(selectSql).toContain('FROM reminder_jobs j');
      expect(selectSql).toContain('JOIN event_occurrences o ON o.id = j.occurrence_id');
      expect(selectSql).toContain('JOIN academic_events e ON e.id = j.event_id');
      expect(selectSql).toContain('LEFT JOIN subjects s ON s.id = e.subject_id');

      // 2. Safe occurrence aliases (avoiding non-existent column errors like o.location alone)
      expect(selectSql).toContain(
        'COALESCE(o.location, o.venue, e.location, e.venue) as occurrence_location',
      );
      expect(selectSql).toContain('COALESCE(o.meet_url, e.meet_url) as occurrence_meet_url');

      // 3. Selection filters and concurrency safety
      expect(selectSql).toContain("j.status = 'pending'");
      expect(selectSql).toContain('j.scheduled_for <= NOW()');
      expect(selectSql).toContain('e.is_active = TRUE');
      expect(selectSql).toContain("o.status != 'cancelled'");
      expect(selectSql).toContain('AND o.start_time > NOW()');
      expect(selectSql).toContain('FOR UPDATE OF j SKIP LOCKED');
    });

    it('queries distinct guild IDs with active events for rolling projection', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [{ guild_id: 'guild-1' }, { guild_id: 'guild-2' }],
          rowCount: 2,
        }),
      };

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      const guilds = await repo.getDistinctGuildIdsWithActiveEvents();

      expect(guilds).toEqual(['guild-1', 'guild-2']);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql] = mockPool.query.mock.calls[0] as [string];
      expect(sql).toContain('SELECT DISTINCT guild_id');
      expect(sql).toContain('WHERE is_active = TRUE');
    });

    it('queries user IDs with delivered/sent status for a specific job to avoid duplicate DMs', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [{ user_id: 'user-101' }, { user_id: 'user-102' }],
          rowCount: 2,
        }),
      };

      const repo = new ReminderRepository(mockPool as unknown as Pool);
      const deliveredIds = await repo.getDeliveredMemberIdsForJob('job-xyz');

      expect(deliveredIds.has('user-101')).toBe(true);
      expect(deliveredIds.has('user-102')).toBe(true);
      expect(deliveredIds.has('user-999')).toBe(false);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('FROM reminder_dm_deliveries');
      expect(sql).toContain("WHERE job_id = $1 AND status IN ('delivered', 'sent')");
      expect(params).toEqual(['job-xyz']);
    });

    it('queries member notification preferences in batch with fallback default', async () => {
      const mockPool = {
        query: vi.fn().mockResolvedValue({
          rows: [
            { user_id: 'user-101', dms_enabled: true },
            { user_id: 'user-102', dms_enabled: false },
          ],
          rowCount: 2,
        }),
      };

      const repo = new ReminderRepository(mockPool as unknown as Pool);
      const preferences = await repo.getMemberPreferencesBatch('guild-1', [
        'user-101',
        'user-102',
        'user-103',
      ]);

      expect(preferences.get('user-101')).toBe(true);
      expect(preferences.get('user-102')).toBe(false);
      expect(preferences.get('user-103')).toBe(true); // default true when absent
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0] as [string, unknown[]];
      expect(sql).toContain('FROM member_notification_preferences');
      expect(sql).toContain('WHERE guild_id = $1 AND user_id = ANY($2::text[])');
      expect(params).toEqual(['guild-1', ['user-101', 'user-102', 'user-103']]);
    });
  });
});
