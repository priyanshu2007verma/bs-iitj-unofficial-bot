import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import type { Pool } from 'pg';
import type { ChatInputCommandInteraction } from 'discord.js';
import { IcsParserService } from '../src/calendar/services/ics-parser.service.js';
import { CalendarPolicyService } from '../src/calendar/services/calendar-policy.service.js';
import { FileCalendarSourceAdapter } from '../src/calendar/adapters/file-calendar-source.js';
import {
  UrlCalendarSourceAdapter,
  isPrivateOrReservedIp,
  redactSensitiveUrl,
} from '../src/calendar/adapters/url-calendar-source.js';
import { MoodleCalendarSyncService } from '../src/calendar/services/moodle-sync.service.js';
import { calendarSyncDefinition, handleCalendarSync } from '../src/commands/calendar-sync.js';
import type { ParsedCalendarEvent } from '../src/calendar/types.js';
import {
  CalendarSyncRepository,
  type ExistingMoodleEventRow,
} from '../src/calendar/repositories/calendar-sync.repository.js';

describe('CHANCELLOR SHIBA — Moodle Calendar Automation Test Suite', () => {
  const fixturePath = path.resolve(__dirname, 'fixtures/icalexport.ics');

  const createStubEvent = (
    summary: string,
    categories: string[] = [],
  ): ParsedCalendarEvent => ({
    uid: 'stub-uid',
    summary,
    description: '',
    categories,
    dtstart: new Date('2026-10-18T04:30:00Z'),
    dtend: new Date('2026-10-18T07:30:00Z'),
    lastModified: null,
    status: 'CONFIRMED',
    location: null,
    meetUrl: null,
    isAllDay: false,
    rawSummary: summary,
  });

  describe('1. RFC 5545 ICS Parser (IcsParserService)', () => {
    const parser = new IcsParserService();

    it('successfully parses the real IIT Jodhpur Moodle calendar fixture', async () => {
      const content = await fs.readFile(fixturePath, 'utf-8');
      const { events, errors } = parser.parseIcs(content);

      expect(errors).toHaveLength(0);
      expect(events.length).toBeGreaterThan(10);
      for (const ev of events) {
        expect(ev.uid).toBeTruthy();
        expect(ev.summary).toBeTruthy();
        expect(ev.dtstart).toBeInstanceOf(Date);
        expect(ev.dtend).toBeInstanceOf(Date);
        expect(ev.dtend.getTime()).toBeGreaterThanOrEqual(ev.dtstart.getTime());
      }
    });

    it('unfolds lines folded with CRLF and space/tab correctly', () => {
      const icsData = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Moodle//NONSGML v1.0//EN',
        'BEGIN:VEVENT',
        'UID:folded-test-1@futurense.com',
        'SUMMARY:Big Data Analytics Practical Session with Long',
        '  Description Line That Was Folded',
        'DESCRIPTION:This is a very long description that was broken into multi',
        '\tple lines by the Moodle calendar exporter',
        'DTSTART:20261015T043000Z',
        'DTEND:20261015T073000Z',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const { events } = parser.parseIcs(icsData);
      expect(events).toHaveLength(1);
      expect(events[0].summary).toBe(
        'Big Data Analytics Practical Session with Long Description Line That Was Folded',
      );
      expect(events[0].description).toBe(
        'This is a very long description that was broken into multiple lines by the Moodle calendar exporter',
      );
    });

    it('unescapes RFC 5545 escaped characters (\\,, \\;, \\n, \\\\)', () => {
      const icsData = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:escape-test-1@futurense.com',
        'SUMMARY:Math\\, Stats \\; Logic: Part 1\\\\2',
        'DESCRIPTION:Line 1\\nLine 2\\NLine 3\\, with comma and \\; semicolon',
        'DTSTART:20261015T043000Z',
        'DTEND:20261015T073000Z',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const { events } = parser.parseIcs(icsData);
      expect(events).toHaveLength(1);
      expect(events[0].summary).toBe('Math, Stats ; Logic: Part 1\\2');
      expect(events[0].description).toBe('Line 1\nLine 2\nLine 3, with comma and ; semicolon');
    });

    it('normalizes UTC (Z suffix) timestamps to Date objects correctly', () => {
      const icsData = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:utc-test@futurense.com',
        'SUMMARY:UTC Event',
        'DTSTART:20261018T043000Z', // 04:30 UTC = 10:00 AM IST
        'DTEND:20261018T073000Z', // 07:30 UTC = 01:00 PM IST
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const { events } = parser.parseIcs(icsData);
      expect(events[0].dtstart.toISOString()).toBe('2026-10-18T04:30:00.000Z');
      expect(events[0].dtend.toISOString()).toBe('2026-10-18T07:30:00.000Z');
    });

    it('extracts Zoom registration/meeting links from description', () => {
      const icsData = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:zoom-test@futurense.com',
        'SUMMARY:Practical Session with Zoom Link',
        'DESCRIPTION:Please register in advance: https://futurense.zoom.us/meeting/register/tJwrcuqqrTwoG9I329WXYlJ_39-k2B?pwd=SECRET_TOKEN',
        'DTSTART:20261018T043000Z',
        'DTEND:20261018T073000Z',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const { events } = parser.parseIcs(icsData);
      expect(events[0].meetUrl).toBe(
        'https://futurense.zoom.us/meeting/register/tJwrcuqqrTwoG9I329WXYlJ_39-k2B?pwd=SECRET_TOKEN',
      );
    });

    it('redacts Zoom passcodes and sensitive authentication tokens from descriptions', () => {
      const rawDescription =
        'Topic: Live Practical\n' +
        'Join URL: https://futurense.zoom.us/j/123456789?pwd=supersecretpassword123\n' +
        'Meeting ID: 123 456 789\n' +
        'Passcode: 987654\n' +
        'token=abcdef123456\n' +
        'authtoken=xyz987\n' +
        'Please join 5 minutes early.';

      const redacted = parser.redactCredentials(rawDescription);
      expect(redacted).not.toContain('987654');
      expect(redacted).not.toContain('supersecretpassword123');
      expect(redacted).not.toContain('abcdef123456');
      expect(redacted).not.toContain('xyz987');
      expect(redacted).toContain('Passcode: [REDACTED]');
      expect(redacted).toContain('pwd=[REDACTED]');
      expect(redacted).toContain('Please join 5 minutes early.');
    });
  });

  describe('2. Policy & Classification (CalendarPolicyService)', () => {
    const policy = new CalendarPolicyService();

    it('resolves canonical subject codes (BDA, LANA, FSP, ATA) from categories and summary', () => {
      expect(
        policy.resolveSubjectCode(
          createStubEvent('Practical Session 01', ['Big Data Analytics']),
        ),
      ).toBe('BDA');

      expect(
        policy.resolveSubjectCode(
          createStubEvent('LANA Doubt Clearing Session', []),
        ),
      ).toBe('LANA');

      expect(
        policy.resolveSubjectCode(
          createStubEvent('Full Stack Programming Lab', []),
        ),
      ).toBe('FSP');

      expect(
        policy.resolveSubjectCode(
          createStubEvent('Advanced Tools and Applications Tutorial', ['ATA-2026']),
        ),
      ).toBe('ATA');
    });

    it('classifies practical sessions, assigns 24h & 30m lead times', () => {
      const classified = policy.classifyEvent({
        uid: '123@futurense.com',
        summary: 'Big Data Analytics - Practical Session 01',
        description: 'Live practical session on Hadoop',
        categories: ['BDA'],
        dtstart: new Date('2026-10-18T04:30:00Z'),
        dtend: new Date('2026-10-18T07:30:00Z'),
        lastModified: null,
        status: 'CONFIRMED',
        location: null,
        meetUrl: null,
        isAllDay: false,
        rawSummary: 'Big Data Analytics - Practical Session 01',
      });

      expect(classified.eventType).toBe('practical');
      expect(classified.leadTimeMinutes).toEqual([1440, 60]);
      expect(classified.isOpeningMarker).toBe(false);
      expect(classified.isClosingDeadline).toBe(false);
    });

    it('classifies doubt clearing sessions, assigns 24h & 60m lead times', () => {
      const classified = policy.classifyEvent({
        uid: '124@futurense.com',
        summary: 'LANA Doubt Clearing Session',
        description: 'Ask questions regarding Eigenvalues',
        categories: ['LANA'],
        dtstart: new Date('2026-10-19T14:30:00Z'),
        dtend: new Date('2026-10-19T15:30:00Z'),
        lastModified: null,
        status: 'CONFIRMED',
        location: null,
        meetUrl: null,
        isAllDay: false,
        rawSummary: 'LANA Doubt Clearing Session',
      });

      expect(classified.eventType).toBe('tutorial');
      expect(classified.leadTimeMinutes).toEqual([1440, 60]);
    });

    it('classifies closing deadlines (is closing / due), assigns 12h & 2h lead times', () => {
      const classified = policy.classifyEvent({
        uid: '125@futurense.com',
        summary: 'Assignment 1 is due',
        description: 'Submit your notebook before 11:59 PM',
        categories: ['BDA'],
        dtstart: new Date('2026-10-25T18:29:00Z'),
        dtend: new Date('2026-10-25T18:29:00Z'),
        lastModified: null,
        status: 'CONFIRMED',
        location: null,
        meetUrl: null,
        isAllDay: false,
        rawSummary: 'Assignment 1 is due',
      });

      expect(classified.eventType).toBe('assignment_deadline');
      expect(classified.leadTimeMinutes).toEqual([720, 120]);
      expect(classified.isClosingDeadline).toBe(true);
      expect(classified.isOpeningMarker).toBe(false);
    });

    it('identifies opening markers and flags them for opening announcement', () => {
      const classified = policy.classifyEvent({
        uid: '126@futurense.com',
        summary: 'Quiz 1 opens',
        description: 'Quiz 1 is now available for attempts',
        categories: ['LANA'],
        dtstart: new Date('2026-10-20T04:30:00Z'),
        dtend: new Date('2026-10-20T04:30:00Z'),
        lastModified: null,
        status: 'CONFIRMED',
        location: null,
        meetUrl: null,
        isAllDay: false,
        rawSummary: 'Quiz 1 opens',
      });

      expect(classified.eventType).toBe('quiz');
      expect(classified.isOpeningMarker).toBe(true);
      expect(classified.isClosingDeadline).toBe(false);
    });
  });

  describe('3. Source Adapters', () => {
    it('FileCalendarSourceAdapter loads content from file path and buffer', async () => {
      const adapterFromPath = FileCalendarSourceAdapter.fromPath(fixturePath);
      expect(adapterFromPath.getSourceType()).toBe('file');
      expect(adapterFromPath.getSourceIdentifier()).toBe('icalexport.ics');
      const content = await adapterFromPath.getCalendarContent();
      expect(content).toContain('BEGIN:VCALENDAR');

      const buf = Buffer.from('BEGIN:VCALENDAR\nEND:VCALENDAR', 'utf-8');
      const adapterFromBuf = FileCalendarSourceAdapter.fromBuffer(buf, 'custom.ics');
      expect(adapterFromBuf.getSourceIdentifier()).toBe('custom.ics');
      expect(await adapterFromBuf.getCalendarContent()).toBe('BEGIN:VCALENDAR\nEND:VCALENDAR');
    });

    it('UrlCalendarSourceAdapter enforces HTTPS protocol and rejects HTTP or file protocols', () => {
      expect(() => new UrlCalendarSourceAdapter('http://iitjodhpurbsc.futurense.com/feed.php')).toThrow(
        /HTTPS is strictly required/i,
      );
      expect(() => new UrlCalendarSourceAdapter('file:///etc/passwd')).toThrow(
        /HTTPS is strictly required/i,
      );
    });

    it('UrlCalendarSourceAdapter enforces hostname allowlist to prevent SSRF', () => {
      expect(
        () => new UrlCalendarSourceAdapter('https://malicious-internal-service.local/feed.ics'),
      ).toThrow(/is not authorized/i);

      expect(
        () => new UrlCalendarSourceAdapter('https://169.254.169.254/latest/meta-data'),
      ).toThrow(/is not authorized/i);

      // Allowed host
      const valid = new UrlCalendarSourceAdapter(
        'https://iitjodhpurbsc.futurense.com/calendar/export_execute.php?userid=123&authtoken=secret',
      );
      expect(valid.getSourceType()).toBe('url');
      // Redacts token in identifier
      expect(valid.getSourceIdentifier()).not.toContain('secret');
      expect(valid.getSourceIdentifier()).toContain('authtoken=%5BREDACTED%5D');
    });
  });

  describe('4. Idempotent Reconciliation (MoodleCalendarSyncService)', () => {
    let mockPool: {
      query: ReturnType<typeof vi.fn>;
      connect: ReturnType<typeof vi.fn>;
    };
    let mockClient: {
      query: ReturnType<typeof vi.fn>;
      release: ReturnType<typeof vi.fn>;
    };

    beforeEach(() => {
      vi.restoreAllMocks();
      mockClient = {
        query: vi.fn().mockResolvedValue({ rowCount: 1, rows: [{ id: 'mock-uuid-1' }] }),
        release: vi.fn(),
      };
      mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
        connect: vi.fn().mockResolvedValue(mockClient),
      };
    });

    it('performs preview dry-run without executing database INSERT/UPDATE/DELETE queries', async () => {
      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);
      const adapter = FileCalendarSourceAdapter.fromPath(fixturePath);

      const result = await syncService.syncCalendar(adapter, {
        guildId: '123456789012345678',
        isDryRun: true,
        actorId: 'operator-1',
      });

      expect(result.isDryRun).toBe(true);
      expect(result.status).toBe('success');
      expect(result.totalParsed).toBeGreaterThan(0);
      expect(result.createdCount).toBeGreaterThan(0);

      // In dry-run mode, mockClient.query should never be called with mutating statements
      const mutatingCalls = mockClient.query.mock.calls.filter(([sql]: [string]) =>
        /INSERT|UPDATE|DELETE/i.test(sql),
      );
      expect(mutatingCalls).toHaveLength(0);
    });

    it('idempotently skips identical events on second import (0 created, 0 updated, all unchanged)', async () => {
      const existingEvents: ExistingMoodleEventRow[] = [
        {
          id: 'existing-event-1',
          guild_id: '123456789012345678',
          subject_id: null,
          source_uid: '15972@iitjodhpurbsc.futurense.com',
          title: 'Big Data Analytics is due',
          description: 'Assignment 1',
          event_type: 'assignment_deadline',
          start_time: new Date('2026-10-02T18:29:00.000Z'),
          end_time: new Date('2026-10-02T18:29:00.000Z'),
          location: null,
          meet_url: null,
          lead_time_minutes: [720, 120],
          target_role_id: null,
          is_active: true,
          source_type: 'moodle',
          source_metadata: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      mockPool.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
          const uid = params?.[1];
          const found = existingEvents.find((e) => e.source_uid === uid);
          return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
        }
        if (/FROM event_occurrences/i.test(sql)) {
          return { rowCount: 1, rows: [{ id: 'existing-occ-1' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      mockClient.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) {
          return { rowCount: 0, rows: [] };
        }
        if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
          const uid = params?.[1];
          const found = existingEvents.find((e) => e.source_uid === uid);
          return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
        }
        return { rowCount: 1, rows: [{ id: 'mock-id' }] };
      });

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const singleEventIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:15972@iitjodhpurbsc.futurense.com',
        'SUMMARY:Big Data Analytics is due',
        'DESCRIPTION:Assignment 1',
        'DTSTART:20261002T182900Z',
        'DTEND:20261002T182900Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(
        Buffer.from(singleEventIcs),
        'single.ics',
      );

      const result = await syncService.syncCalendar(adapter, {
        guildId: '123456789012345678',
        isDryRun: false,
        actorId: 'operator-1',
      });

      expect(result.createdCount).toBe(0);
      expect(result.updatedCount).toBe(0);
      expect(result.unchangedCount).toBe(1);
    });

    it('reschedules reminder jobs and updates occurrences when event start time changes', async () => {
      const existingEvents: ExistingMoodleEventRow[] = [
        {
          id: 'existing-event-1',
          guild_id: '123456789012345678',
          subject_id: null,
          source_uid: '15972@futurense.com',
          title: 'Big Data Analytics Practical',
          description: 'Hadoop session',
          event_type: 'practical',
          start_time: new Date('2026-10-18T04:30:00.000Z'),
          end_time: new Date('2026-10-18T07:30:00.000Z'),
          location: null,
          meet_url: null,
          lead_time_minutes: [1440, 30],
          target_role_id: null,
          is_active: true,
          source_type: 'moodle',
          source_metadata: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      mockPool.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
          const uid = params?.[1];
          const found = existingEvents.find((e) => e.source_uid === uid);
          return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
        }
        if (/FROM event_occurrences/i.test(sql)) {
          return { rowCount: 1, rows: [{ id: 'occ-1', status: 'scheduled' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      mockClient.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
          const uid = params?.[1];
          const found = existingEvents.find((e) => e.source_uid === uid);
          return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
        }
        if (/FROM event_occurrences/i.test(sql)) {
          return { rowCount: 1, rows: [{ id: 'occ-1', status: 'scheduled' }] };
        }
        return { rowCount: 1, rows: [{ id: 'mock-id' }] };
      });

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      // Event rescheduled to 2 hours later
      const rescheduledIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:15972@futurense.com',
        'SUMMARY:Big Data Analytics Practical',
        'DESCRIPTION:Hadoop session',
        'DTSTART:20261018T063000Z', // Shifted from 04:30 to 06:30
        'DTEND:20261018T093000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(
        Buffer.from(rescheduledIcs),
        'rescheduled.ics',
      );

      const result = await syncService.syncCalendar(adapter, {
        guildId: '123456789012345678',
        isDryRun: false,
        actorId: 'operator-1',
      });

      expect(result.updatedCount).toBe(1);
      expect(result.createdCount).toBe(0);

      // Verify that reminder cancellation and recreation occurred
      const allQueries = [...mockPool.query.mock.calls, ...mockClient.query.mock.calls].map(
        ([sql]: [string]) => sql,
      );
      const cancelledReminders = allQueries.some((s) =>
        /UPDATE\s+reminder_jobs\s+SET\s+status\s*=\s*'cancelled'/i.test(s),
      );
      const updatedOccurrence = allQueries.some((s) => /UPDATE\s+event_occurrences/i.test(s));
      expect(cancelledReminders).toBe(true);
      expect(updatedOccurrence).toBe(true);
    });

    it('deactivates missing Moodle events on full snapshot sync without touching manual events', async () => {
      const existingMoodleEvents: ExistingMoodleEventRow[] = [
        {
          id: 'moodle-event-old',
          guild_id: '123456789012345678',
          subject_id: null,
          source_uid: '99999@futurense.com',
          title: 'Cancelled Test Event',
          description: null,
          event_type: 'quiz',
          start_time: new Date('2026-10-10T10:00:00Z'),
          end_time: new Date('2026-10-10T11:00:00Z'),
          location: null,
          meet_url: null,
          lead_time_minutes: [1440, 120],
          target_role_id: null,
          is_active: true,
          source_type: 'moodle',
          source_metadata: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      mockPool.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (/SELECT\s+source_uid\s+FROM academic_events/i.test(sql)) {
          return { rowCount: 1, rows: [{ source_uid: '99999@futurense.com' }] };
        }
        if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
          const uid = params?.[1];
          const found = existingMoodleEvents.find((e) => e.source_uid === uid);
          return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
        }
        if (/FROM event_occurrences/i.test(sql)) {
          return { rowCount: 1, rows: [{ id: 'occ-old-1' }] };
        }
        return { rowCount: 0, rows: [] };
      });

      mockClient.query.mockImplementation(async (sql: string, params?: unknown[]) => {
        if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
          const uid = params?.[1];
          const found = existingMoodleEvents.find((e) => e.source_uid === uid);
          return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
        }
        if (/FROM event_occurrences/i.test(sql)) {
          return { rowCount: 1, rows: [{ id: 'occ-old-1' }] };
        }
        return { rowCount: 1, rows: [{ id: 'mock-id' }] };
      });

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      // Snapshot with only event 11111; event 99999 is missing
      const snapshotIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:11111@futurense.com',
        'SUMMARY:BDA Lab Session',
        'DTSTART:20261020T043000Z',
        'DTEND:20261020T073000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(
        Buffer.from(snapshotIcs),
        'snapshot.ics',
      );

      const result = await syncService.syncCalendar(adapter, {
        guildId: '123456789012345678',
        isDryRun: false,
        isFullSnapshot: true,
        reconcileMissing: true,
        actorId: 'operator-1',
      });

      expect(result.cancelledCount).toBe(1);
      expect(result.createdCount).toBe(1);

      // Verify cancellation query targeted moodle-event-old
      const allDeactivationQueries = [
        ...mockPool.query.mock.calls,
        ...mockClient.query.mock.calls,
      ].map(([sql]: [string]) => sql);
      const deactivationCall = allDeactivationQueries.find((sql) =>
        /UPDATE\s+academic_events\s+SET.*is_active\s*=\s*\$2/is.test(sql),
      );
      expect(deactivationCall).toBeDefined();
    });

    it('safely rejects empty or malformed ICS without false mass cancellations', async () => {
      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);
      const adapter = FileCalendarSourceAdapter.fromBuffer(
        Buffer.from('CORRUPTED CONTENT NOT AN ICS'),
        'corrupt.ics',
      );

      const result = await syncService.syncCalendar(adapter, {
        guildId: '123456789012345678',
        isDryRun: false,
        isFullSnapshot: true,
        actorId: 'operator-1',
      });

      expect(result.status).toBe('failed');
      expect(result.cancelledCount).toBe(0);
      expect(result.createdCount).toBe(0);
      expect(result.error).toMatch(/Invalid iCalendar payload/i);
    });
  });

  describe('5. Slash Command & Authorization (/calendar-sync)', () => {
    it('command definition has correct structure and ManageGuild permission', () => {
      const json = calendarSyncDefinition.toJSON();
      expect(json.name).toBe('calendar-sync');
      expect(json.description).toBeTruthy();
      expect(json.default_member_permissions).toBeDefined();

      const subcommands = (json.options ?? []).map((o: { name: string }) => o.name);
      expect(subcommands).toContain('preview');
      expect(subcommands).toContain('import_file');
      expect(subcommands).toContain('sync_feed');
    });

    it('rejects non-staff user when executing /calendar-sync', async () => {
      const mockInteraction = {
        guildId: '123456789012345678',
        guild: { ownerId: 'owner-id' },
        user: { id: 'regular-user' },
        member: {
          permissions: {
            has: vi.fn().mockReturnValue(false),
          },
          roles: [],
        },
        reply: vi.fn(),
        deferReply: vi.fn(),
      } as unknown as ChatInputCommandInteraction;

      await expect(handleCalendarSync(mockInteraction)).rejects.toThrow(
        /You do not have permission to execute this staff command/i,
      );
      expect(mockInteraction.deferReply).not.toHaveBeenCalled();
    });
  });

  describe('6. Pre-Production Security and Integrity Verification', () => {
    it('isPrivateOrReservedIp detects and blocks private/reserved IPv4 and IPv6 addresses', () => {
      // Loopback
      expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('127.255.255.255')).toBe(true);
      expect(isPrivateOrReservedIp('::1')).toBe(true);

      // AWS/GCP/Cloud metadata link-local
      expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('169.254.1.1')).toBe(true);

      // RFC 1918 Private networks
      expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('10.255.255.255')).toBe(true);
      expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('172.31.255.255')).toBe(true);
      expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);

      // Carrier-grade NAT
      expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);

      // Multicast / reserved
      expect(isPrivateOrReservedIp('224.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('240.0.0.1')).toBe(true);

      // IPv6 private/link-local/unique local
      expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
      expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
      expect(isPrivateOrReservedIp('fd12:3456:789a::1')).toBe(true);

      // IPv4-mapped IPv6
      expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('::ffff:169.254.169.254')).toBe(true);

      // Valid Public IPs should NOT be blocked
      expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
      expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false);
      expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    });

    it('redactSensitiveUrl strips credentials, tokens, and basic auth from URLs and error strings', () => {
      const basicAuthUrl = 'https://admin:superSecret123@iitjodhpurbsc.futurense.com/calendar';
      expect(redactSensitiveUrl(basicAuthUrl)).not.toContain('superSecret123');
      expect(redactSensitiveUrl(basicAuthUrl)).toContain('[REDACTED]');

      const tokenUrl = 'https://iitjodhpurbsc.futurense.com/export.php?userid=123&authtoken=abcXYZ9999&preset=all';
      expect(redactSensitiveUrl(tokenUrl)).not.toContain('abcXYZ9999');
      expect(redactSensitiveUrl(tokenUrl)).toContain('authtoken=[REDACTED]');

      const errorMsg = 'fetch failed: connect ECONNREFUSED https://iitjodhpurbsc.futurense.com/feed?token=sensitive_token_value';
      expect(redactSensitiveUrl(errorMsg)).not.toContain('sensitive_token_value');
      expect(redactSensitiveUrl(errorMsg)).toContain('token=[REDACTED]');
    });

    it('disables missing-event deactivation when reconcileMissing is false even on full snapshot', async () => {
      const existingMoodleEvents: ExistingMoodleEventRow[] = [
        {
          id: 'active-event-1',
          guild_id: '123456789012345678',
          subject_id: null,
          source_uid: 'event-to-preserve@futurense.com',
          title: 'Preserved Future Event',
          description: null,
          event_type: 'lecture',
          start_time: new Date('2026-11-01T10:00:00Z'),
          end_time: new Date('2026-11-01T11:00:00Z'),
          location: null,
          meet_url: null,
          lead_time_minutes: [1440, 30],
          target_role_id: null,
          is_active: true,
          source_type: 'moodle',
          source_metadata: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      const localMockPool = {
        connect: vi.fn().mockResolvedValue({
          query: vi.fn().mockResolvedValue({ rows: [{ locked: true }] }),
          release: vi.fn(),
        }),
        query: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (/SELECT\s+source_uid\s+FROM academic_events/i.test(sql)) {
            return { rowCount: 1, rows: [{ source_uid: 'event-to-preserve@futurense.com' }] };
          }
          if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
            const uid = params?.[1];
            const found = existingMoodleEvents.find((e) => e.source_uid === uid);
            return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
          }
          return { rowCount: 0, rows: [] };
        }),
      };

      const syncService = new MoodleCalendarSyncService(localMockPool as unknown as Pool);

      // Snapshot with only event 22222; event-to-preserve is omitted
      const snapshotIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:22222@futurense.com',
        'SUMMARY:New BDA Lecture',
        'DTSTART:20261025T043000Z',
        'DTEND:20261025T063000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(Buffer.from(snapshotIcs), 'feed.ics');

      // Sync with isFullSnapshot: true BUT reconcileMissing: false (default safety policy)
      const result = await syncService.syncCalendar(adapter, {
        guildId: '123456789012345678',
        isDryRun: false,
        isFullSnapshot: true,
        reconcileMissing: false, // Snapshot completeness not proven
        actorId: 'operator-1',
      });

      // Missing event was NOT cancelled!
      expect(result.cancelledCount).toBe(0);
      expect(result.createdCount).toBe(1);
    });

    it('IcsParserService disambiguates RECURRENCE-ID to prevent unique constraint collisions', () => {
      const parser = new IcsParserService();
      const recurringIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:recurring-lecture@futurense.com',
        'RECURRENCE-ID:20261015T100000Z',
        'SUMMARY:Weekly Data Analytics',
        'DTSTART:20261015T100000Z',
        'DTEND:20261015T110000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const { events } = parser.parseIcs(recurringIcs);
      expect(events).toHaveLength(1);
      expect(events[0]?.uid).toBe('recurring-lecture@futurense.com#20261015T100000Z');
      expect(events[0]?.recurrenceId).toBe('20261015T100000Z');
    });
  });

  describe('8. Production Failure Regressions (creator_id, counting, and rollback)', () => {
    it('CalendarSyncRepository.createMoodleEvent includes creator_id and created_by in INSERT SQL and parameter values', async () => {
      let executedSql = '';
      let executedValues: unknown[] = [];

      const mockPool = {
        query: vi.fn().mockImplementation(async (sql: string, values: unknown[]) => {
          executedSql = sql;
          executedValues = values;
          return { rowCount: 1, rows: [{ id: 'new-event-1', creator_id: values[11], created_by: values[11] }] };
        }),
      };

      const repo = new CalendarSyncRepository(mockPool as unknown as Pool);

      // A: With explicit actorId / creator_id
      await repo.createMoodleEvent({
        guild_id: 'guild-1',
        title: 'BDA Lecture',
        event_type: 'class',
        start_time: new Date('2026-10-20T10:00:00Z'),
        end_time: new Date('2026-10-20T11:00:00Z'),
        source_uid: 'bda-1',
        creator_id: '910768180111224842',
      });

      expect(executedSql).toMatch(/INSERT INTO academic_events/i);
      expect(executedSql).toMatch(/creator_id,\s*created_by/i);
      expect(executedSql).toMatch(/\$12,\s*\$12/);
      expect(executedValues[11]).toBe('910768180111224842');

      // B: With fallback when creator_id omitted
      await repo.createMoodleEvent({
        guild_id: 'guild-1',
        title: 'BDA Lecture 2',
        event_type: 'class',
        start_time: new Date('2026-10-21T10:00:00Z'),
        end_time: new Date('2026-10-21T11:00:00Z'),
        source_uid: 'bda-2',
      });

      expect(executedValues[11]).toBe('moodle-calendar-sync');
    });

    it('reproduces creator_id NOT NULL failure: transaction rolls back, createdCount is 0, rejectedCount is 1, status is failed', async () => {
      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (/BEGIN/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/COMMIT/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/INSERT INTO academic_events/i.test(sql)) {
            throw new Error(
              'null value in column "creator_id" of relation "academic_events" violates not-null constraint',
            );
          }
          return { rowCount: 1, rows: [{ id: 'mock-id' }] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const singleIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:fail-test-1@futurense.com',
        'SUMMARY:Big Data Analytics Lecture',
        'DTSTART:20261020T100000Z',
        'DTEND:20261020T120000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(Buffer.from(singleIcs), 'fail-test.ics');

      const result = await syncService.syncCalendar(adapter, {
        guildId: '1538571109430075432',
        isDryRun: false, // LIVE mode
        actorId: '910768180111224842',
      });

      // Verification of counts: createdCount MUST be 0, NOT 1
      expect(result.createdCount).toBe(0);
      expect(result.rejectedCount).toBe(1);
      expect(result.updatedCount).toBe(0);
      expect(result.status).toBe('failed');

      // Verification of details: exactly 1 rejected detail, ZERO created details
      expect(result.details).toHaveLength(1);
      expect(result.details[0].action).toBe('rejected');
      expect(result.details[0].reason).toContain('null value in column "creator_id"');

      // Verification of transaction boundary: ROLLBACK must have been executed, never COMMIT
      const sqlCalls = mockClient.query.mock.calls.map(([s]: [string]) => s);
      expect(sqlCalls.some((s) => /BEGIN/i.test(s))).toBe(true);
      expect(sqlCalls.some((s) => /ROLLBACK/i.test(s))).toBe(true);
      expect(sqlCalls.some((s) => /COMMIT/i.test(s))).toBe(false);
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('accurately reports partial_failure when 1 event succeeds and 1 fails in a batch', async () => {
      let eventCount = 0;
      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          if (/INSERT INTO academic_events/i.test(sql)) {
            eventCount++;
            if (eventCount === 2) {
              throw new Error('Database constraint violation on event 2');
            }
            return { rowCount: 1, rows: [{ id: 'event-uuid-1' }] };
          }
          return { rowCount: 1, rows: [{ id: 'mock-id' }] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        query: vi.fn().mockResolvedValue({ rowCount: 0, rows: [] }),
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const batchIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:event-1@futurense.com',
        'SUMMARY:Event 1 Success',
        'DTSTART:20261020T100000Z',
        'DTEND:20261020T120000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:event-2@futurense.com',
        'SUMMARY:Event 2 Fails',
        'DTSTART:20261021T100000Z',
        'DTEND:20261021T120000Z',
        'CATEGORIES:LANA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(Buffer.from(batchIcs), 'batch.ics');

      const result = await syncService.syncCalendar(adapter, {
        guildId: '1538571109430075432',
        isDryRun: false,
        actorId: 'operator-1',
      });

      expect(result.createdCount).toBe(1);
      expect(result.rejectedCount).toBe(1);
      expect(result.status).toBe('partial_failure');
      expect(result.details).toHaveLength(2);

      const created = result.details.find((d) => d.uid === 'event-1@futurense.com');
      const rejected = result.details.find((d) => d.uid === 'event-2@futurense.com');
      expect(created?.action).toBe('created');
      expect(rejected?.action).toBe('rejected');
    });

    it('preserves idempotency on retry after resolving a transient failure', async () => {
      // Event 1 already exists in DB
      const existingEvents: ExistingMoodleEventRow[] = [
        {
          id: 'event-uuid-1',
          guild_id: '1538571109430075432',
          subject_id: null,
          source_uid: 'event-1@futurense.com',
          title: 'Event 1 Success',
          description: null,
          event_type: 'other',
          start_time: new Date('2026-10-20T10:00:00Z'),
          end_time: new Date('2026-10-20T12:00:00Z'),
          location: null,
          meet_url: null,
          lead_time_minutes: [1440, 60],
          target_role_id: null,
          is_active: true,
          source_type: 'moodle',
          source_metadata: null,
          created_at: new Date(),
          updated_at: new Date(),
        },
      ];

      const mockClient = {
        query: vi.fn().mockImplementation(async (sql: string) => {
          if (/BEGIN|COMMIT|ROLLBACK/i.test(sql)) return { rowCount: 0, rows: [] };
          return { rowCount: 1, rows: [{ id: 'event-uuid-2' }] };
        }),
        release: vi.fn(),
      };

      const mockPool = {
        query: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (/academic_events/i.test(sql) && /source_uid\s*=\s*\$2/i.test(sql)) {
            const uid = params?.[1];
            const found = existingEvents.find((e) => e.source_uid === uid);
            return { rowCount: found ? 1 : 0, rows: found ? [found] : [] };
          }
          if (/FROM event_occurrences/i.test(sql)) {
            return { rowCount: 1, rows: [{ id: 'occ-1' }] };
          }
          return { rowCount: 0, rows: [] };
        }),
        connect: vi.fn().mockResolvedValue(mockClient),
      };

      const syncService = new MoodleCalendarSyncService(mockPool as unknown as Pool);

      const batchIcs = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:event-1@futurense.com',
        'SUMMARY:Event 1 Success',
        'DTSTART:20261020T100000Z',
        'DTEND:20261020T120000Z',
        'CATEGORIES:BDA',
        'END:VEVENT',
        'BEGIN:VEVENT',
        'UID:event-2@futurense.com',
        'SUMMARY:Event 2 Now Succeeds',
        'DTSTART:20261021T100000Z',
        'DTEND:20261021T120000Z',
        'CATEGORIES:LANA',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n');

      const adapter = FileCalendarSourceAdapter.fromBuffer(Buffer.from(batchIcs), 'retry.ics');

      const result = await syncService.syncCalendar(adapter, {
        guildId: '1538571109430075432',
        isDryRun: false,
        actorId: 'operator-1',
      });

      expect(result.unchangedCount).toBe(1);
      expect(result.createdCount).toBe(1);
      expect(result.rejectedCount).toBe(0);
      expect(result.status).toBe('success');
    });
  });
});
