import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { ScheduleRepository } from '../src/scheduling/repositories/schedule.repository.js';
import { SubjectRepository } from '../src/academic/repositories/subject.repository.js';
import { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';
import { getMigrationFiles } from '../src/database/migrator.js';
import path from 'node:path';

describe('Schedule Editing & Rescheduling Repository Groundwork (Step 1)', () => {
  let mockPool: {
    query: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    mockPool = {
      query: vi.fn(),
      connect: vi.fn(),
    };
  });

  describe('Migration 014 Verification', () => {
    it('discovers 014_academic_notifications_and_edits.sql in correct ascending order', () => {
      const migrationsDir = path.resolve(process.cwd(), 'database/migrations');
      const files = getMigrationFiles(migrationsDir);
      expect(files).toContain('014_academic_notifications_and_edits.sql');
      const idx13 = files.indexOf('013_moodle_calendar_sync.sql');
      const idx14 = files.indexOf('014_academic_notifications_and_edits.sql');
      expect(idx14).toBe(idx13 + 1);
    });
  });

  describe('ScheduleRepository Groundwork', () => {
    it('updates an academic event with deliberate staff manual edit flags', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: 'evt-123',
            guild_id: 'guild-1',
            subject_id: 'sub-1',
            title: 'Updated Linear Algebra Lecture',
            description: 'New agenda',
            event_type: 'lecture',
            is_recurring: false,
            recurrence_rule: null,
            start_time: '2026-10-20T10:00:00.000Z',
            end_time: '2026-10-20T11:00:00.000Z',
            location: 'Room 204',
            venue: 'Room 204',
            meet_url: 'https://meet.google.com/abc-defg-hij',
            lead_time_minutes: [1440, 60],
            target_role_id: 'role-999',
            is_active: true,
            is_manually_edited: true,
            manually_edited_at: '2026-10-16T08:00:00.000Z',
            manually_edited_by: 'staff-user-1',
            created_by: 'creator-user-1',
            created_at: '2026-10-10T00:00:00.000Z',
            updated_at: '2026-10-16T08:00:00.000Z',
          },
        ],
        rowCount: 1,
      });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      const updated = await repo.updateEvent('guild-1', 'evt-123', {
        title: 'Updated Linear Algebra Lecture',
        location: 'Room 204',
        meet_url: 'https://meet.google.com/abc-defg-hij',
        target_role_id: 'role-999',
        is_manually_edited: true,
        manually_edited_by: 'staff-user-1',
      });

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];

      expect(sql).toContain('UPDATE academic_events');
      expect(sql).toContain('is_manually_edited');
      expect(sql).toContain('manually_edited_at = NOW()');
      expect(sql).toContain('manually_edited_by');
      expect(params[0]).toBe('guild-1');
      expect(params[1]).toBe('evt-123');
      expect(updated).not.toBeNull();
      expect(updated?.is_manually_edited).toBe(true);
      expect(updated?.manually_edited_by).toBe('staff-user-1');
      expect(updated?.target_role_id).toBe('role-999');
    });

    it('does not touch is_manually_edited when not specified in updateEvent', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: 'evt-123',
            guild_id: 'guild-1',
            title: 'Automated Title Refresh',
            is_active: true,
            is_manually_edited: false,
            created_by: 'system',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        rowCount: 1,
      });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      await repo.updateEvent('guild-1', 'evt-123', {
        title: 'Automated Title Refresh',
      });

      const [sql] = mockPool.query.mock.calls[0];
      expect(sql).not.toContain('is_manually_edited');
      expect(sql).not.toContain('manually_edited_at');
    });

    it('updates an event occurrence instance with rescheduling status and dates', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: 'occ-123',
            event_id: 'evt-123',
            guild_id: 'guild-1',
            occurrence_date: '2026-10-22',
            start_time: '2026-10-22T10:00:00.000Z',
            end_time: '2026-10-22T11:00:00.000Z',
            title: 'Rescheduled Lecture',
            description: null,
            location: 'Room 301',
            meet_url: null,
            status: 'rescheduled',
            cancellation_reason: 'Instructor request',
            rescheduled_from_id: 'occ-old-001',
            created_at: '2026-10-10T00:00:00.000Z',
            updated_at: '2026-10-16T08:00:00.000Z',
          },
        ],
        rowCount: 1,
      });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      const updatedOcc = await repo.updateOccurrence('guild-1', 'occ-123', {
        occurrence_date: '2026-10-22',
        start_time: new Date('2026-10-22T10:00:00.000Z'),
        end_time: new Date('2026-10-22T11:00:00.000Z'),
        status: 'rescheduled',
        cancellation_reason: 'Instructor request',
        rescheduled_from_id: 'occ-old-001',
      });

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];

      expect(sql).toContain('UPDATE event_occurrences');
      expect(sql).toContain('occurrence_date');
      expect(sql).toContain('status');
      expect(sql).toContain('cancellation_reason');
      expect(sql).toContain('rescheduled_from_id');
      expect(params[0]).toBe('guild-1');
      expect(params[1]).toBe('occ-123');
      expect(updatedOcc?.status).toBe('rescheduled');
      expect(updatedOcc?.rescheduled_from_id).toBe('occ-old-001');
    });

    it('records an audit log entry into academic_audit_logs with JSON changes', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      await repo.recordAuditLog({
        guild_id: 'guild-1',
        entity_type: 'academic_event',
        entity_id: 'evt-123',
        action: 'edit',
        actor_id: 'staff-456',
        changes: {
          start_time: { old: '2026-10-20T10:00:00.000Z', new: '2026-10-22T10:00:00.000Z' },
        },
        reason: 'Holiday rescheduling',
      });

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('INSERT INTO academic_audit_logs');
      expect(params[0]).toBe('guild-1');
      expect(params[1]).toBe('academic_event');
      expect(params[2]).toBe('evt-123');
      expect(params[3]).toBe('edit');
      expect(params[4]).toBe('staff-456');
      expect(params[5]).toBe(
        JSON.stringify({
          start_time: { old: '2026-10-20T10:00:00.000Z', new: '2026-10-22T10:00:00.000Z' },
        }),
      );
      expect(params[6]).toBe('Holiday rescheduling');
    });

    it('fetches occurrence by ID scoped to guild', async () => {
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: 'occ-123',
            event_id: 'evt-123',
            guild_id: 'guild-1',
            occurrence_date: '2026-10-22',
            start_time: '2026-10-22T10:00:00.000Z',
            end_time: '2026-10-22T11:00:00.000Z',
            title: 'Sample Occurrence',
            description: null,
            location: 'Room 101',
            meet_url: null,
            status: 'scheduled',
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        rowCount: 1,
      });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      const occ = await repo.getOccurrenceById('guild-1', 'occ-123');
      expect(occ).not.toBeNull();
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('SELECT * FROM event_occurrences');
      expect(sql).toContain('WHERE guild_id = $1 AND id = $2');
      expect(params).toEqual(['guild-1', 'occ-123']);
    });
  });

  describe('SubjectRepository Default Role Mapping', () => {
    it('updates default_role_id for a subject', async () => {
      mockPool.query.mockResolvedValueOnce({ rowCount: 1 });

      const repo = new SubjectRepository(mockPool as unknown as Pool);
      const success = await repo.updateDefaultRoleId('guild-1', 'BDA', 'role-bda-123');

      expect(success).toBe(true);
      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('UPDATE subjects');
      expect(sql).toContain('default_role_id = $1');
      expect(params).toEqual(['role-bda-123', 'guild-1', 'BDA']);
    });
  });

  describe('AnnouncementRepository Scheduled Announcements', () => {
    it('stores scheduled_for timestamp when creating an announcement draft', async () => {
      const scheduledDate = new Date('2026-10-25T14:00:00.000Z');
      mockPool.query.mockResolvedValueOnce({
        rows: [
          {
            id: 'ann-sched-1',
            guild_id: 'guild-1',
            creator_id: 'staff-1',
            title: 'Scheduled Opening Announcement',
            content: 'Quiz is now open',
            target_channel_id: 'chan-1',
            channel_message_id: null,
            target_role_id: 'role-1',
            dm_broadcast: false,
            status: 'draft',
            channel_status: 'pending',
            channel_error: null,
            total_recipients: 0,
            delivered_count: 0,
            failed_count: 0,
            scheduled_for: scheduledDate.toISOString(),
            created_at: new Date(),
            updated_at: new Date(),
          },
        ],
        rowCount: 1,
      });

      const repo = new AnnouncementRepository(mockPool as unknown as Pool);
      const draft = await repo.createDraft({
        guildId: 'guild-1',
        creatorId: 'staff-1',
        title: 'Scheduled Opening Announcement',
        content: 'Quiz is now open',
        targetChannelId: 'chan-1',
        targetRoleId: 'role-1',
        scheduledFor: scheduledDate,
      });

      expect(mockPool.query).toHaveBeenCalledTimes(1);
      const [sql, params] = mockPool.query.mock.calls[0];
      expect(sql).toContain('scheduled_for');
      expect(params[7]).toEqual(scheduledDate);
      expect(draft.scheduledFor).toEqual(scheduledDate);
    });
  });
});
