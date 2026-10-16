import { describe, it, expect, vi } from 'vitest';
import type { Pool } from 'pg';
import { CalendarPolicyService } from '../src/calendar/services/calendar-policy.service.js';
import {
  MoodleCalendarSyncService,
  normalizeEventTitle,
} from '../src/calendar/services/moodle-sync.service.js';
import { FileCalendarSourceAdapter } from '../src/calendar/adapters/file-calendar-source.js';
import { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';
import type { ParsedCalendarEvent } from '../src/calendar/types.js';

describe('Step 3: Notification Timing Policy and Moodle Opening Synchronization', () => {
  describe('1. CalendarPolicyService Timing Policies', () => {
    const policy = new CalendarPolicyService();

    const makeStub = (summary: string, categories: string[] = []): ParsedCalendarEvent => ({
      uid: 'stub-uid-1',
      summary,
      description: 'Course activity description',
      categories,
      dtstart: new Date('2026-11-01T10:00:00.000Z'),
      dtend: new Date('2026-11-01T11:00:00.000Z'),
      lastModified: null,
      status: 'CONFIRMED',
      location: null,
      meetUrl: null,
      isAllDay: false,
      rawSummary: summary,
    });

    it('assigns [1440, 60] minutes to regular lectures and classes', () => {
      const cls = policy.classifyEvent(makeStub('Data Analytics Lecture 12', ['BDA']));
      expect(cls.eventType).toBe('lecture');
      expect(cls.leadTimeMinutes).toEqual([1440, 60]);
    });

    it('assigns [1440, 60] minutes to practical sessions and labs', () => {
      const cls = policy.classifyEvent(makeStub('Big Data Analytics Practical Session 04', ['BDA']));
      expect(cls.eventType).toBe('practical');
      expect(cls.leadTimeMinutes).toEqual([1440, 60]);
    });

    it('assigns [1440, 60] minutes to tutorials, doubt-clearing, and open discussions', () => {
      const cls1 = policy.classifyEvent(makeStub('LANA Tutorial Session 3', ['LANA']));
      expect(cls1.eventType).toBe('tutorial');
      expect(cls1.leadTimeMinutes).toEqual([1440, 60]);

      const cls2 = policy.classifyEvent(makeStub('Doubt Clearing Session - Week 4', ['FSP']));
      expect(cls2.eventType).toBe('tutorial');
      expect(cls2.leadTimeMinutes).toEqual([1440, 60]);
    });

    it('assigns [720, 120] minutes to assignment deadlines (12h and 2h before closing)', () => {
      const cls = policy.classifyEvent(makeStub('Assignment 2 closes', ['BDA']));
      expect(cls.eventType).toBe('assignment_deadline');
      expect(cls.leadTimeMinutes).toEqual([720, 120]);
      expect(cls.isClosingDeadline).toBe(true);
      expect(cls.isOpeningMarker).toBe(false);
    });

    it('assigns [720, 120] minutes to quiz deadlines (12h and 2h before closing)', () => {
      const cls = policy.classifyEvent(makeStub('Quiz 3 closes', ['LANA']));
      expect(cls.eventType).toBe('quiz');
      expect(cls.leadTimeMinutes).toEqual([720, 120]);
      expect(cls.isClosingDeadline).toBe(true);
      expect(cls.isOpeningMarker).toBe(false);
    });

    it('suppresses automatic announcements for feedback openings and surveys by default', () => {
      const cls = policy.classifyEvent(makeStub('Course Feedback Survey opens', ['BDA']));
      expect(cls.eventType).toBe('other');
      expect(cls.leadTimeMinutes).toEqual([]);
      expect(cls.isStudyMarker).toBe(true);
      expect(cls.isOpeningMarker).toBe(false); // Does not trigger opening announcements
    });

    it('flags opening markers for opening announcement with empty reminder lead times', () => {
      const cls = policy.classifyEvent(makeStub('Assignment 2 opens', ['BDA']));
      expect(cls.eventType).toBe('assignment_deadline');
      expect(cls.isOpeningMarker).toBe(true);
      expect(cls.leadTimeMinutes).toEqual([]); // Anchored to closing marker instead
    });
  });

  describe('2. normalizeEventTitle and Opening/Closing Correlation', () => {
    it('normalizes event titles by stripping opens, closes, is due, and deadline suffixes', () => {
      expect(normalizeEventTitle('Assignment 1 opens')).toBe('Assignment 1');
      expect(normalizeEventTitle('Assignment 1 closes')).toBe('Assignment 1');
      expect(normalizeEventTitle('Quiz 2 - Linear Systems is due')).toBe('Quiz 2 - Linear Systems');
      expect(normalizeEventTitle('Project Submission deadline')).toBe('Project Submission');
    });

    it('correlates opening marker with closing marker to include closing deadline in announcement body', async () => {
      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/SELECT pg_try_advisory_lock/i.test(sql)) return { rows: [{ locked: true }] };
          if (/SELECT pg_advisory_unlock/i.test(sql)) return { rows: [{}] };
          if (/FROM guild_config/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  guild_id: '1538571109430075432',
                  announcements_channel_id: 'chan-1',
                  resources_channel_id: null,
                  classes_channel_id: null,
                  tests_channel_id: 'chan-tests-1',
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          if (/FROM subjects/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [{ id: 'sub-bda-1', default_role_id: '111222333444555666' }],
            };
          }
          if (/SELECT/i.test(sql) && /academic_events/i.test(sql) && /source_uid/i.test(sql)) {
            return { rowCount: 0, rows: [] }; // Not existing yet
          }
          if (/INSERT INTO academic_events/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [{ id: 'evt-new-1', guild_id: '1538571109430075432', event_type: 'assignment_deadline' }],
            };
          }
          if (/INSERT INTO event_occurrences/i.test(sql)) {
            return { rowCount: 1, rows: [{ id: 'occ-new-1' }] };
          }
          if (/INSERT INTO announcements/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 'ann-draft-1',
                  guild_id: '1538571109430075432',
                  creator_id: 'moodle-calendar-sync',
                  title: params?.[2],
                  content: params?.[3],
                  target_channel_id: 'chan-tests-1',
                  target_role_id: params?.[5],
                  dm_broadcast: false,
                  status: 'draft',
                  channel_status: 'pending',
                  total_recipients: 0,
                  delivered_count: 0,
                  failed_count: 0,
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          if (/UPDATE announcements SET status/i.test(sql)) {
            return { rowCount: 1, rows: [] };
          }
          return { rowCount: 1, rows: [{ id: 'mock-id' }] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        query: vi.fn().mockImplementation((sql: string, params?: unknown[]) => mockClient.query(sql, params)),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const correlatedIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:15001@moodle.iitj.ac.in',
        'SUMMARY:Assignment 1 opens',
        'DTSTART:20261022T043000Z',
        'DTEND:20261022T043000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:15002@moodle.iitj.ac.in',
        'SUMMARY:Assignment 1 closes',
        'DTSTART:20261029T182900Z',
        'DTEND:20261029T182900Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(
        Buffer.from(correlatedIcs),
        'correlated.ics',
      );

      const result = await syncService.syncCalendar(adapter, {
        guildId: '1538571109430075432',
        isDryRun: false,
      });

      expect(result.createdCount).toBe(2);
      expect(result.announcementsQueuedCount).toBe(1);

      // Verify the announcement content has correlated closing deadline and default role ID
      const createDraftCalls = mockClient.query.mock.calls.filter((call) =>
        /INSERT INTO announcements/i.test(call[0]),
      );
      expect(createDraftCalls).toHaveLength(1);

      const draftParams = createDraftCalls[0][1];
      const title = draftParams[2];
      const content = draftParams[3];
      const targetRoleId = draftParams[5];
      const scheduledFor = draftParams[7];

      expect(title).toBe('📢 Now Open: Assignment 1 opens');
      expect(content).toContain('**⏰ Closes At / Deadline:**');
      expect(content).toContain('submit before the closing deadline');
      expect(targetRoleId).toBe('111222333444555666'); // Assigned from subject.defaultRoleId
      expect(scheduledFor).toBeInstanceOf(Date); // Future opening scheduled at open time
    });

    it('does not fabricate closing time when opening marker has no matching closing event', async () => {
      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/SELECT pg_try_advisory_lock/i.test(sql)) return { rows: [{ locked: true }] };
          if (/SELECT pg_advisory_unlock/i.test(sql)) return { rows: [{}] };
          if (/FROM guild_config/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  guild_id: '1538571109430075432',
                  announcements_channel_id: 'chan-1',
                  resources_channel_id: null,
                  classes_channel_id: null,
                  tests_channel_id: 'chan-tests-1',
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          if (/FROM subjects/i.test(sql)) {
            return { rowCount: 1, rows: [{ id: 'sub-1', default_role_id: null }] };
          }
          if (/SELECT/i.test(sql) && /academic_events/i.test(sql) && /source_uid/i.test(sql)) {
            return { rowCount: 0, rows: [] };
          }
          if (/academic_events/i.test(sql) && /CLOS/i.test(sql)) {
            return { rowCount: 0, rows: [] }; // No closing event in DB
          }
          if (/INSERT INTO academic_events/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [{ id: 'evt-new-2', guild_id: '1538571109430075432', event_type: 'assignment_deadline' }],
            };
          }
          if (/INSERT INTO event_occurrences/i.test(sql)) {
            return { rowCount: 1, rows: [{ id: 'occ-new-2' }] };
          }
          if (/INSERT INTO announcements/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 'ann-draft-2',
                  guild_id: '1538571109430075432',
                  creator_id: 'moodle-calendar-sync',
                  title: params?.[2],
                  content: params?.[3],
                  target_channel_id: 'chan-tests-1',
                  target_role_id: null,
                  dm_broadcast: false,
                  status: 'draft',
                  channel_status: 'pending',
                  total_recipients: 0,
                  delivered_count: 0,
                  failed_count: 0,
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          return { rowCount: 1, rows: [{ id: 'mock-id' }] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        query: vi.fn().mockImplementation((sql: string, params?: unknown[]) => mockClient.query(sql, params)),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const standaloneOpeningIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:15003@moodle.iitj.ac.in',
        'SUMMARY:Midterm Project opens',
        'DTSTART:20261110T043000Z',
        'DTEND:20261110T043000Z',
        'CATEGORIES:ATA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(
        Buffer.from(standaloneOpeningIcs),
        'standalone.ics',
      );

      await syncService.syncCalendar(adapter, { guildId: '1538571109430075432', isDryRun: false });

      const createDraftCalls = mockClient.query.mock.calls.filter((call) =>
        /INSERT INTO announcements/i.test(call[0]),
      );
      expect(createDraftCalls).toHaveLength(1);

      const content = createDraftCalls[0][1][3];
      expect(content).not.toContain('**⏰ Closes At / Deadline:**');
      expect(content).toContain('*Please review closing times and course instructions on Moodle.*');
    });
  });

  describe('3. Scheduled Announcement Claiming & Future Openings', () => {
    it('claimQueuedAnnouncements ignores future scheduled announcements and only claims eligible due items', async () => {
      const mockQuery = vi.fn().mockImplementation(async (sql: string) => {
        if (/SELECT\s+\*\s+FROM\s+announcements/i.test(sql) && /status\s*=\s*'queued'/i.test(sql)) {
          // SQL contains scheduled_for <= NOW() filter
          expect(sql).toContain('scheduled_for <= NOW()');
          return {
            rowCount: 1,
            rows: [
              {
                id: 'ann-due-now',
                guild_id: '1538571109430075432',
                creator_id: 'user-1',
                title: 'Due Announcement',
                content: 'Ready to post',
                target_channel_id: 'chan-1',
                channel_message_id: null,
                target_role_id: null,
                dm_broadcast: false,
                status: 'queued',
                channel_status: 'pending',
                channel_error: null,
                total_recipients: 0,
                delivered_count: 0,
                failed_count: 0,
                locked_by: null,
                locked_at: null,
                lease_expires_at: null,
                scheduled_for: new Date(Date.now() - 60000), // Past
                created_at: new Date(),
                updated_at: new Date(),
              },
            ],
          };
        }
        return { rowCount: 1, rows: [] };
      });

      const mockClient = { query: mockQuery, release: vi.fn() };
      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        query: mockQuery,
      } as unknown as Pool;

      const repo = new AnnouncementRepository(mockPool);
      const claimed = await repo.claimQueuedAnnouncements('worker-token-1', 5, 120);

      expect(claimed).toHaveLength(1);
      expect(claimed[0].id).toBe('ann-due-now');
    });
  });

  describe('4. Stale Opening Suppression & Manual-Edit Protection', () => {
    it('suppresses opening announcements older than 2 hours to avoid misleading students', async () => {
      const staleOpeningDate = new Date(Date.now() - 3 * 3600 * 1000); // 3 hours ago

      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/SELECT pg_try_advisory_lock/i.test(sql)) return { rows: [{ locked: true }] };
          if (/SELECT pg_advisory_unlock/i.test(sql)) return { rows: [{}] };
          if (/FROM guild_config/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  guild_id: '1538571109430075432',
                  announcements_channel_id: 'chan-1',
                  resources_channel_id: null,
                  classes_channel_id: null,
                  tests_channel_id: 'chan-tests-1',
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          if (/FROM subjects/i.test(sql)) return { rowCount: 1, rows: [{ id: 'sub-1' }] };
          if (/SELECT/i.test(sql) && /academic_events/i.test(sql) && /source_uid/i.test(sql)) {
            return { rowCount: 0, rows: [] };
          }
          if (/INSERT INTO academic_events/i.test(sql)) {
            return { rowCount: 1, rows: [{ id: 'evt-stale-1', guild_id: '1538571109430075432' }] };
          }
          if (/INSERT INTO event_occurrences/i.test(sql)) {
            return { rowCount: 1, rows: [{ id: 'occ-stale-1' }] };
          }
          return { rowCount: 1, rows: [{ id: 'mock-id' }] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        query: vi.fn().mockImplementation((sql: string) => mockClient.query(sql)),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const staleIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:15004@moodle.iitj.ac.in',
        'SUMMARY:Quiz 1 opens',
        `DTSTART:${staleOpeningDate.toISOString().replace(/[-:]/g, '').split('.')[0]}Z`,
        `DTEND:${staleOpeningDate.toISOString().replace(/[-:]/g, '').split('.')[0]}Z`,
        'CATEGORIES:LANA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(Buffer.from(staleIcs), 'stale.ics');
      const result = await syncService.syncCalendar(adapter, { guildId: '1538571109430075432', isDryRun: false });

      expect(result.createdCount).toBe(1);
      // Suppressed because it opened > 2 hours ago
      expect(result.announcementsQueuedCount).toBe(0);

      const createDraftCalls = mockClient.query.mock.calls.filter((call) =>
        /INSERT INTO announcements/i.test(call[0]),
      );
      expect(createDraftCalls).toHaveLength(0);
    });

    it('protects staff-edited events from unintended Moodle sync overwrites', async () => {
      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/SELECT pg_try_advisory_lock/i.test(sql)) return { rows: [{ locked: true }] };
          if (/SELECT pg_advisory_unlock/i.test(sql)) return { rows: [{}] };
          if (/FROM guild_config/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  guild_id: '1538571109430075432',
                  announcements_channel_id: 'chan-1',
                  resources_channel_id: null,
                  classes_channel_id: null,
                  tests_channel_id: 'chan-tests-1',
                  created_at: new Date(),
                  updated_at: new Date(),
                },
              ],
            };
          }
          if (/academic_events/i.test(sql) && /source_uid/i.test(sql)) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: 'evt-staff-edited',
                  guild_id: '1538571109430075432',
                  source_uid: '15005@moodle.iitj.ac.in',
                  title: 'Staff Modified Title',
                  description: 'Staff custom room link',
                  start_time: new Date('2026-11-05T10:00:00Z'),
                  end_time: new Date('2026-11-05T11:00:00Z'),
                  event_type: 'lecture',
                  lead_time_minutes: [1440, 60],
                  is_active: true,
                  is_manually_edited: true, // Staff modified!
                  manually_edited_at: new Date(),
                  manually_edited_by: 'staff-user-1',
                },
              ],
            };
          }
          return { rowCount: 1, rows: [] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        connect: vi.fn().mockResolvedValue(mockClient),
        query: vi.fn().mockImplementation((sql: string) => mockClient.query(sql)),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const modifiedIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:15005@moodle.iitj.ac.in',
        'SUMMARY:Original Moodle Title That Was Edited',
        'DTSTART:20261105T100000Z',
        'DTEND:20261105T110000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(Buffer.from(modifiedIcs), 'sync.ics');
      const result = await syncService.syncCalendar(adapter, { guildId: '1538571109430075432', isDryRun: false });

      // Overwrite must be rejected/preserved
      expect(result.updatedCount).toBe(0);
      expect(result.unchangedCount).toBe(1);

      const updateEventCalls = mockClient.query.mock.calls.filter((call) =>
        /UPDATE academic_events/i.test(call[0]),
      );
      expect(updateEventCalls).toHaveLength(0);

      const detail = result.details.find((d) => d.uid === '15005@moodle.iitj.ac.in');
      expect(detail?.action).toBe('unchanged');
      expect(detail?.reason).toContain('is_manually_edited = true');
    });
  });

  describe('5. Read-Only Pending Reminder Reconciliation Dry-Run', () => {
    it('analyzes pending reminder jobs against the timing policy without modifying any database records', async () => {
      const { analyzePendingReminders } = await import('../scripts/reconcile-pending-reminders.js');

      const mockQuery = vi.fn().mockImplementation(async (sql: string, _params?: unknown[]) => {
        // Safety verification: only SELECT queries are permitted
        expect(sql.trim().toUpperCase().startsWith('SELECT')).toBe(true);

        return {
          rowCount: 4,
          rows: [
            // 1. Lecture with matching 60m reminder
            {
              job_id: 'job-1',
              guild_id: '1538571109430075432',
              event_id: 'evt-1',
              occurrence_id: 'occ-1',
              event_title: 'BDA Lecture 1',
              event_type: 'lecture',
              occurrence_start_time: new Date('2026-11-01T10:00:00Z'),
              job_lead_time_minutes: 60,
              job_scheduled_for: new Date('2026-11-01T09:00:00Z'),
              job_status: 'pending',
              target_role_id: null,
              is_manually_edited: false,
            },
            // 2. Assignment deadline with legacy 30m reminder (discrepant: expected 720 or 120)
            {
              job_id: 'job-2',
              guild_id: '1538571109430075432',
              event_id: 'evt-2',
              occurrence_id: 'occ-2',
              event_title: 'Assignment 1 closes',
              event_type: 'assignment_deadline',
              occurrence_start_time: new Date('2026-11-02T18:29:00Z'),
              job_lead_time_minutes: 30,
              job_scheduled_for: new Date('2026-11-02T17:59:00Z'),
              job_status: 'pending',
              target_role_id: null,
              is_manually_edited: false,
            },
            // 3. Staff manually edited event with custom lead time (must be preserved)
            {
              job_id: 'job-3',
              guild_id: '1538571109430075432',
              event_id: 'evt-3',
              occurrence_id: 'occ-3',
              event_title: 'Special Guest Lecture',
              event_type: 'lecture',
              occurrence_start_time: new Date('2026-11-03T14:00:00Z'),
              job_lead_time_minutes: 15,
              job_scheduled_for: new Date('2026-11-03T13:45:00Z'),
              job_status: 'pending',
              target_role_id: null,
              is_manually_edited: true,
            },
            // 4. Feedback survey reminder (obsolete under new policy: expected [])
            {
              job_id: 'job-4',
              guild_id: '1538571109430075432',
              event_id: 'evt-4',
              occurrence_id: 'occ-4',
              event_title: 'Feedback Survey opens',
              event_type: 'other',
              occurrence_start_time: new Date('2026-11-04T04:30:00Z'),
              job_lead_time_minutes: 1440,
              job_scheduled_for: new Date('2026-11-03T04:30:00Z'),
              job_status: 'pending',
              target_role_id: null,
              is_manually_edited: false,
            },
          ],
        };
      });

      const mockPool = { query: mockQuery } as unknown as Pool;

      const report = await analyzePendingReminders('1538571109430075432', mockPool);

      expect(report.totalPendingJobs).toBe(4);
      expect(report.matchingJobsCount).toBe(2); // job-1 (matches 60m) + job-3 (staff manual edit preserved)
      expect(report.discrepantJobsCount).toBe(1); // job-2 (30m vs [720, 120])
      expect(report.obsoleteJobsCount).toBe(1); // job-4 (other has no automated reminders)

      const actions = report.proposedModifications;
      expect(actions.find((a) => a.jobId === 'job-1')?.action).toBe('retain');
      expect(actions.find((a) => a.jobId === 'job-2')?.action).toBe('reschedule');
      expect(actions.find((a) => a.jobId === 'job-3')?.action).toBe('retain');
      expect(actions.find((a) => a.jobId === 'job-4')?.action).toBe('cancel');
    });
  });
});
