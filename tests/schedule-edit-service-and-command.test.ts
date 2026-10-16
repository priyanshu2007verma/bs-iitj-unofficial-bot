import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import {
  ChatInputCommandInteraction,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { ScheduleService } from '../src/scheduling/services/schedule.service.js';
import { ScheduleRepository } from '../src/scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import { AnnouncementRepository } from '../src/announcements/repositories/announcement.repository.js';
import { GuildConfigRepository } from '../src/database/repositories/guild-config.repository.js';
import { CalendarSyncRepository } from '../src/calendar/repositories/calendar-sync.repository.js';
import { SchedulerWorker } from '../src/scheduling/worker.js';
import { handleScheduleEdit, scheduleEditDefinition } from '../src/commands/schedule-edit.js';
import * as poolModule from '../src/database/pool.js';
import type { AcademicEvent, CorrectionNoticeOutboxEntry, EventOccurrence } from '../src/scheduling/types.js';

describe('ScheduleService & /schedule-edit Command (Step 4)', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleUserId = '987654321098765432';
  const sampleEventId = '11111111-2222-3333-4444-555555555555';
  const sampleOccurrenceId = '22222222-3333-4444-5555-666666666666';

  const sampleEventDbRow = {
    id: sampleEventId,
    guild_id: sampleGuildId,
    subject_id: 'sub-1',
    subject_code: 'LANA',
    subject_name: 'Linear Algebra',
    title: 'Linear Algebra Lecture',
    description: 'Eigenvalues and Eigenvectors',
    event_type: 'lecture',
    is_recurring: false,
    recurrence_rule: null,
    start_time: '2026-10-20T10:00:00.000Z',
    end_time: '2026-10-20T11:00:00.000Z',
    location: 'Room 101',
    venue: 'Room 101',
    meet_url: 'https://meet.google.com/test-meet',
    lead_time_minutes: [1440, 60],
    target_role_id: '1538571109430075499',
    is_active: true,
    is_manually_edited: false,
    manually_edited_at: null,
    manually_edited_by: null,
    source_type: 'manual',
    source_uid: null,
    source_metadata: {
      openingAnnouncementId: 'ann-123',
    },
    created_by: sampleUserId,
    created_at: '2026-10-10T00:00:00.000Z',
    updated_at: '2026-10-10T00:00:00.000Z',
  };

  const sampleOccurrenceDbRow = {
    id: sampleOccurrenceId,
    event_id: sampleEventId,
    guild_id: sampleGuildId,
    occurrence_date: '2026-10-20',
    start_time: '2026-10-20T10:00:00.000Z',
    end_time: '2026-10-20T11:00:00.000Z',
    title: 'Linear Algebra Lecture',
    description: 'Eigenvalues and Eigenvectors',
    venue: 'Room 101',
    location: 'Room 101',
    meet_url: 'https://meet.google.com/test-meet',
    status: 'scheduled',
    rescheduled_from_id: null,
    cancellation_reason: null,
    created_at: '2026-10-10T00:00:00.000Z',
    updated_at: '2026-10-10T00:00:00.000Z',
  };

  let mockPool: {
    query: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
  };
  let mockClient: {
    query: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
  };
  let mockScheduleRepo: {
    getEventById: ReturnType<typeof vi.fn>;
    getOccurrenceById: ReturnType<typeof vi.fn>;
    updateEvent: ReturnType<typeof vi.fn>;
    updateOccurrence: ReturnType<typeof vi.fn>;
    recordAuditLog: ReturnType<typeof vi.fn>;
    cancelEventSeries: ReturnType<typeof vi.fn>;
    cancelOccurrence: ReturnType<typeof vi.fn>;
    updateOccurrenceStatus: ReturnType<typeof vi.fn>;
    getOccurrenceByEventAndDate: ReturnType<typeof vi.fn>;
    enqueueCorrectionNotice: ReturnType<typeof vi.fn>;
    claimPendingCorrectionNotices: ReturnType<typeof vi.fn>;
    markCorrectionNoticeSent: ReturnType<typeof vi.fn>;
    markCorrectionNoticeFailed: ReturnType<typeof vi.fn>;
    getCorrectionNoticeById: ReturnType<typeof vi.fn>;
  };
  let mockReminderRepo: {
    reconcileRemindersForRescheduledOccurrence: ReturnType<typeof vi.fn>;
    cancelPendingJobsForOccurrence: ReturnType<typeof vi.fn>;
    cancelPendingJobsForEvent: ReturnType<typeof vi.fn>;
  };
  let mockAnnouncementRepo: {
    getById: ReturnType<typeof vi.fn>;
  };
  let mockGuildConfigRepo: {
    getGuildConfig: ReturnType<typeof vi.fn>;
  };
  let mockDiscordClient: {
    channels: {
      fetch: ReturnType<typeof vi.fn>;
    };
  };

  const sampleEvent: AcademicEvent = {
    id: sampleEventId,
    guild_id: sampleGuildId,
    subject_id: 'sub-1',
    subject_code: 'LANA',
    title: 'Linear Algebra Lecture',
    description: 'Eigenvalues and Eigenvectors',
    event_type: 'lecture',
    is_recurring: false,
    recurrence_rule: null,
    start_time: new Date('2026-10-20T10:00:00.000Z'),
    end_time: new Date('2026-10-20T11:00:00.000Z'),
    location: 'Room 101',
    meet_url: 'https://meet.google.com/test-meet',
    lead_time_minutes: [1440, 60],
    target_role_id: '1538571109430075499',
    is_active: true,
    is_manually_edited: false,
    source_metadata: {
      openingAnnouncementId: 'ann-123',
    },
    created_by: sampleUserId,
    created_at: new Date('2026-10-10T00:00:00.000Z'),
    updated_at: new Date('2026-10-10T00:00:00.000Z'),
  };

  const sampleOccurrence: EventOccurrence = {
    id: sampleOccurrenceId,
    event_id: sampleEventId,
    guild_id: sampleGuildId,
    occurrence_date: '2026-10-20',
    start_time: new Date('2026-10-20T10:00:00.000Z'),
    end_time: new Date('2026-10-20T11:00:00.000Z'),
    title: 'Linear Algebra Lecture',
    description: 'Eigenvalues and Eigenvectors',
    location: 'Room 101',
    meet_url: 'https://meet.google.com/test-meet',
    status: 'scheduled',
    rescheduled_from_id: null,
    cancellation_reason: null,
    created_at: new Date('2026-10-10T00:00:00.000Z'),
    updated_at: new Date('2026-10-10T00:00:00.000Z'),
  };

  beforeEach(() => {
    vi.restoreAllMocks();

    const queryHandler = vi.fn(async (sql: string, params?: unknown[]) => {
      const q = String(sql).toUpperCase();
      if (q.includes('FROM EVENT_OCCURRENCES') && (q.includes('ID = $2') || q.includes('OCCURRENCE_DATE = $3'))) {
        return { rows: [sampleOccurrenceDbRow], rowCount: 1 };
      }
      if (q.includes('FROM ACADEMIC_EVENTS') && (q.includes('ID = $2') || q.includes('ID = $1'))) {
        return { rows: [sampleEventDbRow], rowCount: 1 };
      }
      if (q.includes('UPDATE EVENT_OCCURRENCES') && q.includes('RETURNING')) {
        return {
          rows: [
            {
              ...sampleOccurrenceDbRow,
              start_time: '2026-10-21T14:00:00.000Z',
              end_time: '2026-10-21T15:00:00.000Z',
              occurrence_date: '2026-10-21',
            },
          ],
          rowCount: 1,
        };
      }
      if (q.includes('UPDATE ACADEMIC_EVENTS') && q.includes('RETURNING')) {
        return {
          rows: [
            {
              ...sampleEventDbRow,
              title: typeof params?.[2] === 'string' ? params[2] : sampleEventDbRow.title,
              is_manually_edited: true,
            },
          ],
          rowCount: 1,
        };
      }
      if (q.includes("UPDATE EVENT_OCCURRENCES SET STATUS = 'CANCELLED'")) {
        return { rows: [{ ...sampleOccurrenceDbRow, status: 'cancelled' }], rowCount: 1 };
      }
      if (q.includes('GUILD_CONFIGS')) {
        return {
          rows: [
            {
              guild_id: sampleGuildId,
              classes_channel_id: 'channel-999',
              tests_channel_id: 'channel-998',
              announcements_channel_id: 'channel-997',
            },
          ],
          rowCount: 1,
        };
      }
      if (q.includes('ANNOUNCEMENTS')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });

    mockClient = {
      query: vi.fn(queryHandler),
      release: vi.fn(),
    };

    mockPool = {
      query: vi.fn(queryHandler),
      connect: vi.fn().mockResolvedValue(mockClient),
    };

    mockScheduleRepo = {
      getEventById: vi.fn().mockResolvedValue(sampleEvent),
      getOccurrenceById: vi.fn().mockResolvedValue(sampleOccurrence),
      getOccurrenceByEventAndDate: vi.fn().mockResolvedValue(sampleOccurrence),
      updateEvent: vi.fn().mockResolvedValue({ ...sampleEvent, is_manually_edited: true }),
      updateOccurrence: vi.fn().mockResolvedValue({
        ...sampleOccurrence,
        start_time: new Date('2026-10-21T14:00:00.000Z'),
        end_time: new Date('2026-10-21T15:00:00.000Z'),
        occurrence_date: '2026-10-21',
      }),
      updateOccurrenceStatus: vi.fn().mockResolvedValue(sampleOccurrence),
      recordAuditLog: vi.fn().mockResolvedValue(undefined),
      cancelEventSeries: vi.fn().mockResolvedValue(true),
      cancelOccurrence: vi.fn().mockResolvedValue(sampleOccurrence),
      enqueueCorrectionNotice: vi.fn().mockImplementation((input: unknown) => {
        const inp = input as import('../src/scheduling/types.js').EnqueueCorrectionNoticeInput;
        return Promise.resolve({
          id: 'outbox-test-1',
          ...inp,
          status: 'pending',
          attempts: 0,
          max_attempts: 5,
          discord_message_id: null,
          error_message: null,
          locked_at: null,
          locked_by: null,
          lease_expires_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        });
      }),
      claimPendingCorrectionNotices: vi.fn().mockResolvedValue([]),
      markCorrectionNoticeSent: vi.fn().mockResolvedValue(undefined),
      markCorrectionNoticeFailed: vi.fn().mockResolvedValue(undefined),
      getCorrectionNoticeById: vi.fn().mockResolvedValue(null),
      getDistinctGuildIdsWithActiveEvents: vi.fn().mockResolvedValue([]),
      getActiveEvents: vi.fn().mockResolvedValue([]),
    };

    mockReminderRepo = {
      reconcileRemindersForRescheduledOccurrence: vi.fn().mockResolvedValue({
        cancelledCount: 1,
        createdOrUpdatedCount: 2,
      }),
      cancelPendingJobsForOccurrence: vi.fn().mockResolvedValue(1),
      cancelPendingJobsForEvent: vi.fn().mockResolvedValue(2),
    };

    mockAnnouncementRepo = {
      getById: vi.fn().mockResolvedValue({
        id: 'ann-123',
        guildId: sampleGuildId,
        title: 'Original Announcement',
        targetChannelId: 'channel-999',
        channelMessageId: 'msg-888',
      }),
    };

    mockGuildConfigRepo = {
      getGuildConfig: vi.fn().mockResolvedValue({
        guildId: sampleGuildId,
        classesChannelId: 'channel-999',
        testsChannelId: 'channel-998',
        announcementsChannelId: 'channel-997',
      }),
    };

    mockDiscordClient = {
      channels: {
        fetch: vi.fn(),
      },
    };
  });

  describe('ScheduleService.rescheduleOccurrence', () => {
    it('atomically reschedules occurrence within a transaction, marks is_manually_edited, reconciles reminders, and logs audit', async () => {
      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
      );

      const newStart = new Date('2026-10-21T14:00:00.000Z');
      const newEnd = new Date('2026-10-21T15:00:00.000Z');

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: newStart,
        newEndTime: newEnd,
        actorId: sampleUserId,
        reason: 'Instructor request',
        publishCorrectionNotice: false,
      });

      // Verify transaction boundary
      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalledTimes(1);

      // Verify occurrence update
      expect(mockScheduleRepo.updateOccurrence).toHaveBeenCalledWith(
        sampleGuildId,
        sampleOccurrenceId,
        expect.objectContaining({
          start_time: newStart,
          end_time: newEnd,
          occurrence_date: '2026-10-21',
          status: 'scheduled',
          rescheduled_from_id: sampleOccurrenceId,
        }),
        mockClient,
      );

      // Verify manual edit flag set on parent event
      expect(mockScheduleRepo.updateEvent).toHaveBeenCalledWith(
        sampleGuildId,
        sampleEventId,
        expect.objectContaining({
          is_manually_edited: true,
          manually_edited_by: sampleUserId,
        }),
        mockClient,
      );

      // Verify reminder reconciliation called
      expect(mockReminderRepo.reconcileRemindersForRescheduledOccurrence).toHaveBeenCalledWith(
        expect.objectContaining({
          guild_id: sampleGuildId,
          event_id: sampleEventId,
          occurrence_id: sampleOccurrenceId,
          start_time: newStart,
        }),
        mockClient,
        'Rescheduled: Instructor request',
      );

      // Verify audit log record
      expect(mockScheduleRepo.recordAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          guild_id: sampleGuildId,
          entity_type: 'event_occurrence',
          entity_id: sampleOccurrenceId,
          action: 'reschedule',
          actor_id: sampleUserId,
          changes: expect.objectContaining({
            start_time: expect.any(Object),
            end_time: expect.any(Object),
            occurrence_date: expect.any(Object),
          }),
          reason: 'Instructor request',
        }),
        mockClient,
      );

      expect(result.cancelledPendingRemindersCount).toBe(1);
      expect(result.newRemindersCreatedCount).toBe(2);
      expect(result.event.is_manually_edited).toBe(true);
    });

    it('rolls back database transaction completely if occurrence update fails', async () => {
      mockScheduleRepo.updateOccurrence.mockRejectedValueOnce(new Error('DB occurrence update failed'));

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      await expect(
        service.rescheduleOccurrence({
          guildId: sampleGuildId,
          occurrenceId: sampleOccurrenceId,
          newStartTime: new Date('2026-10-21T14:00:00.000Z'),
          actorId: sampleUserId,
        }),
      ).rejects.toThrow('DB occurrence update failed');

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid timestamps where new end time precedes start time', async () => {
      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const newStart = new Date('2026-10-21T14:00:00.000Z');
      const newEnd = new Date('2026-10-21T13:00:00.000Z'); // Before start!

      await expect(
        service.rescheduleOccurrence({
          guildId: sampleGuildId,
          occurrenceId: sampleOccurrenceId,
          newStartTime: newStart,
          newEndTime: newEnd,
          actorId: sampleUserId,
        }),
      ).rejects.toThrow('End time cannot precede start time.');

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
    });

    it('handles original Discord announcement message edit failure gracefully without failing reschedule', async () => {
      const mockChannel = {
        isTextBased: () => true,
        messages: {
          fetch: vi.fn().mockResolvedValue(null), // Message not found in Discord
        },
        send: vi.fn().mockResolvedValue({ id: 'correction-notice-msg-1' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: new Date('2026-10-21T14:00:00.000Z'),
        actorId: sampleUserId,
        publishCorrectionNotice: true,
      });

      // DB changes succeeded
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      // Discord edit reported failure honestly rather than throwing or faking success
      expect(result.originalAnnouncementEdited).toBe(false);
      expect(result.originalAnnouncementEditError).toContain('Original message msg-888 not found');
      // Correction notice sent separately
      expect(result.correctionNoticeSent).toBe(true);
      expect(result.correctionNoticeMessageId).toBe('correction-notice-msg-1');

      // Verify restricted allowedMentions on correction notice
      expect(mockChannel.send).toHaveBeenCalledWith(
        expect.objectContaining({
          allowedMentions: {
            roles: ['1538571109430075499'],
            parse: [],
          },
          content: expect.stringContaining('<@&1538571109430075499>'),
        }),
      );
    });
  });

  describe('ScheduleService.editSchedule', () => {
    it('atomically updates metadata, marks is_manually_edited, and logs audit', async () => {
      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const result = await service.editSchedule({
        guildId: sampleGuildId,
        eventId: sampleEventId,
        title: 'Advanced Linear Algebra',
        location: 'LH-3',
        actorId: sampleUserId,
        reason: 'Room change and syllabus expansion',
      });

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalledTimes(1);

      expect(mockScheduleRepo.updateEvent).toHaveBeenCalledWith(
        sampleGuildId,
        sampleEventId,
        expect.objectContaining({
          title: 'Advanced Linear Algebra',
          location: 'LH-3',
          is_manually_edited: true,
          manually_edited_by: sampleUserId,
        }),
        mockClient,
      );

      expect(mockScheduleRepo.recordAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          guild_id: sampleGuildId,
          entity_type: 'academic_event',
          entity_id: sampleEventId,
          action: 'edit',
          actor_id: sampleUserId,
          reason: 'Room change and syllabus expansion',
        }),
        mockClient,
      );

      expect(result.auditLogged).toBe(true);
    });

    it('rejects empty title or overly long description', async () => {
      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      await expect(
        service.editSchedule({
          guildId: sampleGuildId,
          eventId: sampleEventId,
          title: '   ',
          actorId: sampleUserId,
        }),
      ).rejects.toThrow('Title must be between 1 and 200 characters.');

      await expect(
        service.editSchedule({
          guildId: sampleGuildId,
          eventId: sampleEventId,
          description: 'a'.repeat(2001),
          actorId: sampleUserId,
        }),
      ).rejects.toThrow('Description cannot exceed 2000 characters.');
    });
  });

  describe('/schedule-edit Command Definition & Handler', () => {
    function createMockInteraction(
      subcommand: string,
      options: Record<string, unknown> = {},
      isStaff = true,
      guildId: string | null = sampleGuildId,
    ) {
      const bitfield = new PermissionsBitField();
      if (isStaff) {
        bitfield.add(PermissionFlagsBits.ManageGuild);
      }

      const member = {
        id: sampleUserId,
        permissions: bitfield,
        roles: { cache: new Map() },
      };

      const replyMock = vi.fn().mockResolvedValue(undefined);
      const deferReplyMock = vi.fn().mockResolvedValue(undefined);
      const editReplyMock = vi.fn().mockResolvedValue(undefined);

      return {
        guildId,
        user: { id: sampleUserId, tag: 'StaffUser#0001' },
        guild: { id: sampleGuildId, ownerId: 'owner-id' },
        member,
        client: mockDiscordClient,
        deferred: false,
        replied: false,
        options: {
          getSubcommand: vi.fn(() => subcommand),
          getString: vi.fn((key: string) => (options[key] as string) ?? null),
          getInteger: vi.fn((key: string) => (options[key] as number) ?? null),
        },
        reply: replyMock,
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;
    }

    beforeEach(() => {
      vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);
    });

    it('registers definition with ManageGuild default permissions and 3 subcommands', () => {
      expect(scheduleEditDefinition.name).toBe('schedule-edit');
      const json = scheduleEditDefinition.toJSON();
      expect(json.options).toHaveLength(3);
      const subNames = json.options?.map((o) => o.name);
      expect(subNames).toContain('reschedule');
      expect(subNames).toContain('details');
      expect(subNames).toContain('cancel');
    });

    it('rejects execution outside a guild (e.g. in DM)', async () => {
      const interaction = createMockInteraction('reschedule', {}, true, null);
      await handleScheduleEdit(interaction);

      expect(interaction.reply).toHaveBeenCalledWith({
        content: 'This command can only be used inside a Discord server.',
        flags: MessageFlags.Ephemeral,
      });
      expect(interaction.deferReply).not.toHaveBeenCalled();
    });

    it('rejects unauthorized non-staff members', async () => {
      const interaction = createMockInteraction('reschedule', {}, false);
      await expect(handleScheduleEdit(interaction)).rejects.toThrow(/permission/i);
    });

    it('validates invalid UUID and malformed date/time strings on reschedule', async () => {
      // 1. Invalid UUID
      const badUuidInteraction = createMockInteraction('reschedule', {
        occurrence_id: 'not-a-uuid',
        date: '2026-10-21',
        time: '14:00',
      });
      await handleScheduleEdit(badUuidInteraction);
      expect(badUuidInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Invalid occurrence ID format'),
        }),
      );

      // 2. Invalid date
      const badDateInteraction = createMockInteraction('reschedule', {
        occurrence_id: sampleOccurrenceId,
        date: '2026-13-45',
        time: '14:00',
      });
      await handleScheduleEdit(badDateInteraction);
      expect(badDateInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Invalid date format'),
        }),
      );

      // 3. Invalid time
      const badTimeInteraction = createMockInteraction('reschedule', {
        occurrence_id: sampleOccurrenceId,
        date: '2026-10-21',
        time: '25:99',
      });
      await handleScheduleEdit(badTimeInteraction);
      expect(badTimeInteraction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('Invalid time format'),
        }),
      );
    });

    it('successfully processes reschedule subcommand and renders confirmation embed', async () => {
      const interaction = createMockInteraction('reschedule', {
        occurrence_id: sampleOccurrenceId,
        date: '2026-10-21',
        time: '14:00',
        duration: 60,
        reason: 'Postponed due to festival',
      });

      await handleScheduleEdit(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: '🗓️ Academic Occurrence Rescheduled',
              }),
            }),
          ]),
        }),
      );
    });

    it('rejects details subcommand when no update fields are specified', async () => {
      const interaction = createMockInteraction('details', {
        event_id: sampleEventId,
      });

      await handleScheduleEdit(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringContaining('At least one field to update'),
        }),
      );
    });

    it('successfully processes details subcommand and renders confirmation embed', async () => {
      const interaction = createMockInteraction('details', {
        event_id: sampleEventId,
        title: 'New Linear Algebra Title',
        location: 'Auditorium 2',
        reason: 'Shifted to bigger room',
      });

      await handleScheduleEdit(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: '✏️ Academic Schedule Details Updated',
              }),
            }),
          ]),
        }),
      );
    });

    it('successfully processes cancel subcommand for a single occurrence', async () => {
      const interaction = createMockInteraction('cancel', {
        event_id: sampleEventId,
        date: '2026-10-20',
        reason: 'Professor emergency',
      });

      await handleScheduleEdit(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: '🚫 Schedule Occurrence Cancelled',
              }),
            }),
          ]),
        }),
      );
    });

    it('successfully processes cancel subcommand using occurrence_id directly', async () => {
      const interaction = createMockInteraction('cancel', {
        event_id: sampleEventId,
        occurrence_id: sampleOccurrenceId,
        reason: 'Lab maintenance',
      });

      await handleScheduleEdit(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.arrayContaining([
            expect.objectContaining({
              data: expect.objectContaining({
                title: '🚫 Schedule Occurrence Cancelled',
              }),
            }),
          ]),
        }),
      );
    });
  });

  describe('Step 4 Hardening: Reminder Delivery & Race Protection', () => {
    it('never reactivates an inconsistent job if channel_delivery_status is sent', async () => {
      const mockExec = {
        query: vi.fn(),
      };
      // 1. Obsolete jobs update
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });
      // 2. Existing job lookup returns status = 'cancelled' but channel_delivery_status = 'sent'
      mockExec.query.mockResolvedValueOnce({
        rows: [{ id: 'job-1', status: 'cancelled', channel_delivery_status: 'sent' }],
        rowCount: 1,
      });

      const repo = new ReminderRepository(mockPool as unknown as Pool);
      const res = await repo.reconcileRemindersForRescheduledOccurrence(
        {
          guild_id: sampleGuildId,
          event_id: sampleEventId,
          occurrence_id: sampleOccurrenceId,
          start_time: new Date(Date.now() + 86400000 * 2), // in future
          lead_time_minutes: [60],
        },
        mockExec as unknown as PoolClient,
      );

      // Verify it skipped reactivation
      expect(res.createdOrUpdatedCount).toBe(0);
      expect(mockExec.query).not.toHaveBeenCalledWith(
        expect.stringContaining('UPDATE reminder_jobs\n          SET scheduled_for'),
        expect.anything(),
      );
    });

    it('never reactivates an inconsistent job if member DMs were already delivered', async () => {
      const mockExec = {
        query: vi.fn(),
      };
      // 1. Obsolete jobs update
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });
      // 2. Existing job lookup returns status = 'cancelled', channel_delivery_status = 'pending'
      mockExec.query.mockResolvedValueOnce({
        rows: [{ id: 'job-2', status: 'cancelled', channel_delivery_status: 'pending' }],
        rowCount: 1,
      });
      // 3. DM check returns 1 delivered DM
      mockExec.query.mockResolvedValueOnce({
        rows: [{ 1: 1 }],
        rowCount: 1,
      });

      const repo = new ReminderRepository(mockPool as unknown as Pool);
      const res = await repo.reconcileRemindersForRescheduledOccurrence(
        {
          guild_id: sampleGuildId,
          event_id: sampleEventId,
          occurrence_id: sampleOccurrenceId,
          start_time: new Date(Date.now() + 86400000 * 2),
          lead_time_minutes: [60],
        },
        mockExec as unknown as PoolClient,
      );

      expect(res.createdOrUpdatedCount).toBe(0);
      expect(mockExec.query).not.toHaveBeenCalledWith(
        expect.stringContaining('UPDATE reminder_jobs\n          SET scheduled_for'),
        expect.anything(),
      );
    });

    it('safely reactivates a cancelled job that was never delivered anywhere', async () => {
      const mockExec = {
        query: vi.fn(),
      };
      // 1. Obsolete jobs update
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });
      // 2. Existing job lookup returns status = 'cancelled', channel_delivery_status = 'pending'
      mockExec.query.mockResolvedValueOnce({
        rows: [{ id: 'job-3', status: 'cancelled', channel_delivery_status: 'pending' }],
        rowCount: 1,
      });
      // 3. DM check returns 0 delivered DMs
      mockExec.query.mockResolvedValueOnce({
        rows: [],
        rowCount: 0,
      });
      // 4. Update query succeeds
      mockExec.query.mockResolvedValueOnce({
        rowCount: 1,
      });

      const repo = new ReminderRepository(mockPool as unknown as Pool);
      const res = await repo.reconcileRemindersForRescheduledOccurrence(
        {
          guild_id: sampleGuildId,
          event_id: sampleEventId,
          occurrence_id: sampleOccurrenceId,
          start_time: new Date(Date.now() + 86400000 * 2),
          lead_time_minutes: [60],
        },
        mockExec as unknown as PoolClient,
      );

      expect(res.createdOrUpdatedCount).toBe(1);
      expect(mockExec.query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE reminder_jobs'),
        expect.arrayContaining(['job-3']),
      );
    });
  });

  describe('Step 4 Hardening: Audit Log Savepoint Isolation', () => {
    it('catches 42P01 table-not-found error, rolls back to savepoint, and allows parent transaction to succeed', async () => {
      const mockExec = {
        query: vi.fn(),
      };
      // SAVEPOINT
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });
      // INSERT throws 42P01
      const tableNotFoundErr = new Error('relation "academic_audit_logs" does not exist') as Error & { code: string };
      tableNotFoundErr.code = '42P01';
      mockExec.query.mockRejectedValueOnce(tableNotFoundErr);
      // ROLLBACK TO SAVEPOINT
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      await expect(
        repo.recordAuditLog(
          {
            guild_id: sampleGuildId,
            entity_type: 'academic_event',
            entity_id: sampleEventId,
            action: 'edit',
            actor_id: sampleUserId,
            changes: {},
          },
          mockExec as unknown as PoolClient,
        ),
      ).resolves.not.toThrow();

      expect(mockExec.query).toHaveBeenCalledWith('SAVEPOINT audit_log_savepoint');
      expect(mockExec.query).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT audit_log_savepoint');
    });

    it('rethrows unrelated database errors and rolls back savepoint', async () => {
      const mockExec = {
        query: vi.fn(),
      };
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });
      // Foreign key error
      const fkErr = new Error('foreign key violation') as Error & { code: string };
      fkErr.code = '23503';
      mockExec.query.mockRejectedValueOnce(fkErr);
      mockExec.query.mockResolvedValueOnce({ rowCount: 0 });

      const repo = new ScheduleRepository(mockPool as unknown as Pool);
      await expect(
        repo.recordAuditLog(
          {
            guild_id: sampleGuildId,
            entity_type: 'academic_event',
            entity_id: sampleEventId,
            action: 'edit',
            actor_id: sampleUserId,
            changes: {},
          },
          mockExec as unknown as PoolClient,
        ),
      ).rejects.toThrow('foreign key violation');

      expect(mockExec.query).toHaveBeenCalledWith('ROLLBACK TO SAVEPOINT audit_log_savepoint');
    });
  });

  describe('Step 4 Hardening: Recurring Series vs Single Occurrence Protection', () => {
    it('does NOT mark parent event is_manually_edited when rescheduling a single occurrence of a recurring series', async () => {
      const recurringEvent: AcademicEvent = {
        ...sampleEvent,
        is_recurring: true,
      };
      mockScheduleRepo.getEventById.mockResolvedValue(recurringEvent);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: new Date('2026-10-21T14:00:00.000Z'),
        actorId: sampleUserId,
        publishCorrectionNotice: false,
      });

      // updateOccurrence was called
      expect(mockScheduleRepo.updateOccurrence).toHaveBeenCalled();
      // updateEvent should NOT have been called to freeze the series
      expect(mockScheduleRepo.updateEvent).not.toHaveBeenCalled();
      expect(result.event.is_manually_edited).toBe(false);
    });

    it('skips editing series-wide announcement when rescheduling a recurring occurrence', async () => {
      const recurringEvent: AcademicEvent = {
        ...sampleEvent,
        is_recurring: true,
      };
      mockScheduleRepo.getEventById.mockResolvedValue(recurringEvent);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: new Date('2026-10-21T14:00:00.000Z'),
        actorId: sampleUserId,
        publishCorrectionNotice: false,
      });

      expect(result.originalAnnouncementEdited).toBe(false);
      expect(result.originalAnnouncementEditError).toContain(
        'Skipped editing series-wide announcement for single recurring occurrence reschedule',
      );
    });
  });

  describe('Step 4 Hardening: cancelSchedule Transaction Rollback', () => {
    it('rolls back database transaction if reminder job cancellation fails during occurrence cancellation', async () => {
      mockReminderRepo.cancelPendingJobsForOccurrence.mockRejectedValueOnce(
        new Error('DB reminder cancel error'),
      );

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
      );

      await expect(
        service.cancelSchedule(sampleGuildId, sampleEventId, '2026-10-20', 'Test error', sampleUserId),
      ).rejects.toThrow('DB reminder cancel error');

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalledTimes(1);
    });
  });

  describe('Step 4.1 Production Safety: Correction Notice Outbox', () => {
    const sampleOutboxEntry: CorrectionNoticeOutboxEntry = {
      id: 'outbox-101',
      guild_id: sampleGuildId,
      event_id: sampleEventId,
      occurrence_id: sampleOccurrenceId,
      action: 'rescheduled',
      target_channel_id: 'channel-999',
      target_role_id: '1538571109430075499',
      notice_title: '⚠️ RESCHEDULED: Linear Algebra Lecture',
      notice_content: '📢 Attention <@&1538571109430075499> — Schedule Correction:',
      embed_data: { title: '⚠️ RESCHEDULED: Linear Algebra Lecture' },
      status: 'pending',
      attempts: 0,
      max_attempts: 5,
      discord_message_id: null,
      error_message: null,
      locked_at: null,
      locked_by: null,
      lease_expires_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };

    it('enqueues correction notice inside database transaction before COMMIT', async () => {
      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockResolvedValue({ id: 'discord-msg-outbox-1' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: new Date('2026-10-21T14:00:00.000Z'),
        actorId: sampleUserId,
        publishCorrectionNotice: true,
      });

      expect(mockScheduleRepo.enqueueCorrectionNotice).toHaveBeenCalledWith(
        expect.objectContaining({
          guild_id: sampleGuildId,
          event_id: sampleEventId,
          occurrence_id: sampleOccurrenceId,
          action: 'rescheduled',
          target_channel_id: 'channel-999',
          target_role_id: '1538571109430075499',
        }),
        mockClient,
      );
      expect(result.correctionNoticeSent).toBe(true);
      expect(result.correctionNoticeMessageId).toBe('discord-msg-outbox-1');
    });

    it('prevents duplicate sends by checking existing discord_message_id before dispatching', async () => {
      const alreadySentEntry: CorrectionNoticeOutboxEntry = {
        ...sampleOutboxEntry,
        discord_message_id: 'existing-msg-999',
      };

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const res = await service.dispatchCorrectionNotice(alreadySentEntry);

      expect(res.sent).toBe(true);
      expect(res.messageId).toBe('existing-msg-999');
      // Discord fetch or send must NOT be called
      expect(mockDiscordClient.channels.fetch).not.toHaveBeenCalled();
      // Idempotently updates DB record
      expect(mockScheduleRepo.markCorrectionNoticeSent).toHaveBeenCalledWith(
        alreadySentEntry.id,
        'existing-msg-999',
      );
    });

    it('recovers and dispatches pending notices upon process restart / worker run', async () => {
      const pendingEntries: CorrectionNoticeOutboxEntry[] = [
        { ...sampleOutboxEntry, id: 'outbox-pending-1' },
        { ...sampleOutboxEntry, id: 'outbox-pending-2', target_channel_id: 'channel-998' },
      ];
      mockScheduleRepo.claimPendingCorrectionNotices.mockResolvedValue(pendingEntries);

      const mockChannel = {
        isTextBased: () => true,
        send: vi
          .fn()
          .mockResolvedValueOnce({ id: 'msg-recovered-1' })
          .mockResolvedValueOnce({ id: 'msg-recovered-2' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const summary = await service.processPendingCorrectionNotices('worker-crash-recovery');

      expect(mockScheduleRepo.claimPendingCorrectionNotices).toHaveBeenCalledWith(
        'worker-crash-recovery',
        10,
        300,
      );
      expect(summary.processed).toBe(2);
      expect(summary.sent).toBe(2);
      expect(summary.failed).toBe(0);
      expect(mockScheduleRepo.markCorrectionNoticeSent).toHaveBeenCalledWith(
        'outbox-pending-1',
        'msg-recovered-1',
      );
      expect(mockScheduleRepo.markCorrectionNoticeSent).toHaveBeenCalledWith(
        'outbox-pending-2',
        'msg-recovered-2',
      );
    });

    it('handles transient Discord delivery failure by recording error and incrementing attempts without losing notice', async () => {
      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockRejectedValue(new Error('Discord API 503: Service Unavailable')),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const res = await service.dispatchCorrectionNotice(sampleOutboxEntry);

      expect(res.sent).toBe(false);
      expect(res.error).toContain('503: Service Unavailable');
      expect(mockScheduleRepo.markCorrectionNoticeFailed).toHaveBeenCalledWith(
        sampleOutboxEntry.id,
        expect.stringContaining('503: Service Unavailable'),
        false,
      );
    });

    it('marks notice permanently failed if channel is missing or not text-based', async () => {
      mockDiscordClient.channels.fetch.mockResolvedValue(null);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const res = await service.dispatchCorrectionNotice(sampleOutboxEntry);

      expect(res.sent).toBe(false);
      expect(res.error).toContain('not accessible or not text-based');
      expect(mockScheduleRepo.markCorrectionNoticeFailed).toHaveBeenCalledWith(
        sampleOutboxEntry.id,
        expect.stringContaining('not accessible or not text-based'),
        true,
      );
    });
  });

  describe('Step 4.1 Production Safety: Pre-014 Schema Resilience & Compatibility', () => {
    it('ScheduleRepository.enqueueCorrectionNotice catches 42P01 error and gracefully returns null without aborting transaction', async () => {
      const repoMockClient = {
        query: vi.fn(async (sql: string) => {
          const q = String(sql).toUpperCase();
          if (q.includes('INSERT INTO SCHEDULE_CORRECTION_OUTBOX')) {
            const err = new Error('relation "schedule_correction_outbox" does not exist') as Error & {
              code: string;
            };
            err.code = '42P01';
            throw err;
          }
          return { rows: [], rowCount: 0 };
        }),
      };

      const realRepo = new ScheduleRepository(mockPool as unknown as Pool);

      const result = await realRepo.enqueueCorrectionNotice(
        {
          guild_id: sampleGuildId,
          event_id: sampleEventId,
          occurrence_id: sampleOccurrenceId,
          action: 'rescheduled',
          target_channel_id: 'channel-999',
          notice_title: 'Test Notice',
          notice_content: 'Content',
          embed_data: {},
        },
        repoMockClient as unknown as PoolClient,
      );

      expect(result).toBeNull();
      expect(repoMockClient.query).toHaveBeenCalledWith('SAVEPOINT outbox_enqueue_savepoint');
      expect(repoMockClient.query).toHaveBeenCalledWith(
        'ROLLBACK TO SAVEPOINT outbox_enqueue_savepoint',
      );
    });

    it('ScheduleService smoothly falls back to direct Discord send when outbox table is absent (pre-014 schema)', async () => {
      // Mock enqueue returning null (simulating missing 014 table)
      mockScheduleRepo.enqueueCorrectionNotice.mockResolvedValue(null);

      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockResolvedValue({ id: 'direct-fallback-msg-1' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: new Date('2026-10-21T14:00:00.000Z'),
        actorId: sampleUserId,
        publishCorrectionNotice: true,
      });

      expect(result.correctionNoticeSent).toBe(true);
      expect(result.correctionNoticeMessageId).toBe('direct-fallback-msg-1');
      expect(mockChannel.send).toHaveBeenCalled();
    });

    it('AnnouncementRepository.claimQueuedAnnouncements catches 42703 error on scheduled_for and falls back cleanly', async () => {
      const claimClient = {
        query: vi.fn(async (sql: string) => {
          const q = String(sql).toUpperCase();
          if (q.includes('FROM ANNOUNCEMENTS') && q.includes('SCHEDULED_FOR')) {
            const err = new Error('column "scheduled_for" does not exist') as Error & {
              code: string;
            };
            err.code = '42703';
            throw err;
          }
          if (q.includes('FROM ANNOUNCEMENTS') && !q.includes('SCHEDULED_FOR')) {
            return {
              rows: [
                {
                  id: 'ann-fallback-1',
                  guild_id: sampleGuildId,
                  creator_id: sampleUserId,
                  title: 'Fallback Announcement',
                  content: 'Content',
                  target_channel_id: 'channel-1',
                  target_role_id: null,
                  dm_broadcast: false,
                  status: 'queued',
                  channel_status: 'pending',
                  total_recipients: 0,
                  delivered_count: 0,
                  failed_count: 0,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
              ],
              rowCount: 1,
            };
          }
          if (q.includes("UPDATE ANNOUNCEMENTS SET STATUS = 'PROCESSING'")) {
            return { rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }),
        release: vi.fn(),
      };

      const claimPool = {
        connect: vi.fn().mockResolvedValue(claimClient),
      };

      const announcementRepo = new AnnouncementRepository(claimPool as unknown as Pool);
      const claimed = await announcementRepo.claimQueuedAnnouncements('owner-token-1', 5, 120);

      expect(claimed.length).toBe(1);
      expect(claimed[0].id).toBe('ann-fallback-1');
      expect(claimClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(claimClient.query).toHaveBeenCalledWith('BEGIN');
      expect(claimClient.query).toHaveBeenCalledWith('COMMIT');
    });

    it('CalendarSyncRepository.getSubjectDetailsByCode returns null defaultRoleId in pre-014 schema without throwing 42703', async () => {
      const calSyncPool = {
        query: vi.fn().mockResolvedValue({
          rows: [
            {
              id: 'sub-pre-014',
              guild_id: sampleGuildId,
              code: 'CS101',
              name: 'Computer Science',
              // default_role_id does not exist in pre-014 row
            },
          ],
          rowCount: 1,
        }),
      };

      const calRepo = new CalendarSyncRepository(calSyncPool as unknown as Pool);
      const result = await calRepo.getSubjectDetailsByCode(sampleGuildId, 'CS101');

      expect(result).not.toBeNull();
      expect(result?.id).toBe('sub-pre-014');
      expect(result?.defaultRoleId).toBeNull();
    });
  });

  describe('Step 14A Hardening: Correction Notice Outbox Background Recovery & Concurrency', () => {
    const sampleOutboxEntry: CorrectionNoticeOutboxEntry = {
      id: 'outbox-101',
      guild_id: sampleGuildId,
      event_id: sampleEventId,
      occurrence_id: sampleOccurrenceId,
      action: 'rescheduled',
      target_channel_id: 'channel-999',
      target_role_id: '1538571109430075499',
      notice_title: 'Schedule Correction: Linear Algebra Lecture',
      notice_content: '',
      embed_data: {
        title: '🗓️ Academic Schedule Rescheduled',
        color: 0x5865f2,
        description: 'Notice of schedule update.',
      },
      status: 'pending',
      attempts: 0,
      max_attempts: 5,
      discord_message_id: null,
      error_message: null,
      locked_at: null,
      locked_by: null,
      lease_expires_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };

    it('processes pending correction notices during scheduled worker tick', async () => {
      const mockOutboxEntry: CorrectionNoticeOutboxEntry = {
        ...sampleOutboxEntry,
        id: 'outbox-worker-tick-1',
        notice_content: '📢 Attention <@&1538571109430075499> — Schedule Correction:',
      };
      mockScheduleRepo.claimPendingCorrectionNotices.mockResolvedValue([mockOutboxEntry]);

      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-worker-tick-1' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const reminderRepoMock = {
        recoverStaleJobs: vi.fn().mockResolvedValue(0),
        claimDueJobs: vi.fn().mockResolvedValue([]),
      };
      const notificationServiceMock = {
        processJob: vi.fn().mockResolvedValue(undefined),
      };

      const worker = new SchedulerWorker(
        reminderRepoMock as unknown as ReminderRepository,
        service,
        notificationServiceMock as unknown as import('../src/scheduling/services/notification.service.js').NotificationService,
      );

      worker.start();
      await worker.tick();
      await worker.stop();

      expect(mockScheduleRepo.claimPendingCorrectionNotices).toHaveBeenCalledWith(
        'scheduler-worker',
        10,
        300,
      );
      expect(mockChannel.send).toHaveBeenCalledTimes(1);
      expect(mockScheduleRepo.markCorrectionNoticeSent).toHaveBeenCalledWith(
        'outbox-worker-tick-1',
        'msg-worker-tick-1',
      );
    });

    it('recovers expired processing leases where lease_expires_at < NOW()', async () => {
      const expiredLeaseEntry: CorrectionNoticeOutboxEntry = {
        ...sampleOutboxEntry,
        id: 'outbox-expired-lease-1',
        status: 'processing',
        lease_expires_at: new Date(Date.now() - 60000),
        attempts: 1,
      };
      mockScheduleRepo.claimPendingCorrectionNotices.mockResolvedValue([expiredLeaseEntry]);

      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-lease-recovered' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const result = await service.processPendingCorrectionNotices('worker-lease-sweep');

      expect(result.processed).toBe(1);
      expect(result.sent).toBe(1);
      expect(mockScheduleRepo.markCorrectionNoticeSent).toHaveBeenCalledWith(
        'outbox-expired-lease-1',
        'msg-lease-recovered',
      );
    });

    it('prevents overlapping outbox sweeps within the same process', async () => {
      let resolveFirstSweep: () => void;
      const firstSweepPromise = new Promise<CorrectionNoticeOutboxEntry[]>((resolve) => {
        resolveFirstSweep = () =>
          resolve([
            {
              ...sampleOutboxEntry,
              id: 'outbox-slow-1',
            },
          ]);
      });

      mockScheduleRepo.claimPendingCorrectionNotices.mockImplementationOnce(() => firstSweepPromise);

      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-slow-1' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const sweep1 = service.processPendingCorrectionNotices('worker-1');
      const sweep2 = await service.processPendingCorrectionNotices('worker-2');
      expect(sweep2).toEqual({ processed: 0, sent: 0, failed: 0 });

      resolveFirstSweep!();
      const sweep1Result = await sweep1;
      expect(sweep1Result.processed).toBe(1);
      expect(sweep1Result.sent).toBe(1);
    });

    it('isolates transient outbox sweep failure so scheduler tick does not crash or fail', async () => {
      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      vi.spyOn(service, 'processPendingCorrectionNotices').mockRejectedValueOnce(
        new Error('Database network timeout during outbox claim'),
      );

      const reminderRepoMock = {
        recoverStaleJobs: vi.fn().mockResolvedValue(0),
        claimDueJobs: vi.fn().mockResolvedValue([]),
      };
      const notificationServiceMock = {
        processJob: vi.fn().mockResolvedValue(undefined),
      };

      const worker = new SchedulerWorker(
        reminderRepoMock as unknown as ReminderRepository,
        service,
        notificationServiceMock as unknown as import('../src/scheduling/services/notification.service.js').NotificationService,
      );

      worker.start();
      await expect(worker.tick()).resolves.not.toThrow();

      const status = worker.getStatus();
      expect(status.lastTickError).toBeNull();
      await worker.stop();
    });

    it('skips immediate post-commit dispatch if background worker already claimed the notice', async () => {
      mockScheduleRepo.claimCorrectionNoticeById = vi.fn().mockResolvedValue(null);

      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn().mockResolvedValue({ id: 'msg-immediate-should-not-fire' }),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const result = await service.rescheduleOccurrence({
        guildId: sampleGuildId,
        occurrenceId: sampleOccurrenceId,
        newStartTime: new Date('2026-10-21T14:00:00.000Z'),
        actorId: sampleUserId,
        publishCorrectionNotice: true,
      });

      expect(mockScheduleRepo.claimCorrectionNoticeById).toHaveBeenCalledWith(
        'outbox-test-1',
        'immediate-dispatch',
        300,
      );
      expect(mockChannel.send).not.toHaveBeenCalled();
      expect(result.correctionNoticeSent).toBe(false);
    });

    it('skips Discord send if notice discord_message_id is already set in DB', async () => {
      mockScheduleRepo.getCorrectionNoticeById = vi.fn().mockResolvedValue({
        ...sampleOutboxEntry,
        id: 'outbox-already-sent',
        discord_message_id: 'discord-msg-existing-123',
        status: 'sent',
      });

      const mockChannel = {
        isTextBased: () => true,
        send: vi.fn(),
      };
      mockDiscordClient.channels.fetch.mockResolvedValue(mockChannel);

      const service = new ScheduleService(
        mockPool as unknown as Pool,
        mockScheduleRepo as unknown as ScheduleRepository,
        mockReminderRepo as unknown as ReminderRepository,
        mockAnnouncementRepo as unknown as AnnouncementRepository,
        mockGuildConfigRepo as unknown as GuildConfigRepository,
        mockDiscordClient as unknown as import('discord.js').Client,
      );

      const res = await service.dispatchCorrectionNotice({
        ...sampleOutboxEntry,
        id: 'outbox-already-sent',
        discord_message_id: null,
      });

      expect(res.sent).toBe(true);
      expect(res.messageId).toBe('discord-msg-existing-123');
      expect(mockChannel.send).not.toHaveBeenCalled();
    });

    it('ScheduleRepository claim queries verify FOR UPDATE SKIP LOCKED and lease expiration semantics', async () => {
      const testClient = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('SELECT *')) {
            return Promise.resolve({
              rows: [
                {
                  id: 42,
                  guild_id: sampleGuildId,
                  event_id: sampleEventId,
                  occurrence_id: sampleOccurrenceId,
                  action: 'rescheduled',
                  target_channel_id: 'channel-999',
                  notice_title: 'Notice',
                  notice_content: 'Content',
                  embed_data: {},
                  status: 'pending',
                  attempts: 0,
                  max_attempts: 5,
                },
              ],
              rowCount: 1,
            });
          }
          return Promise.resolve({ rows: [], rowCount: 1 });
        }),
        release: vi.fn(),
      };
      const testPool = {
        connect: vi.fn().mockResolvedValue(testClient),
        query: vi.fn(),
      };

      const repo = new ScheduleRepository(testPool as unknown as Pool);
      const claimed = await repo.claimPendingCorrectionNotices('test-worker-node', 5, 120);

      expect(claimed.length).toBe(1);
      expect(claimed[0].id).toBe('42');
      expect(testClient.query).toHaveBeenCalledWith(
        expect.stringContaining('FOR UPDATE SKIP LOCKED'),
        [5],
      );
      expect(testClient.query).toHaveBeenCalledWith(
        expect.stringContaining("lease_expires_at = NOW() + ($2 || ' seconds')::INTERVAL"),
        ['test-worker-node', 120, [42]],
      );
    });
  });
});
