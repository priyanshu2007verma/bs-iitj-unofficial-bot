import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { ChatInputCommandInteraction, ButtonInteraction, MessageFlags } from 'discord.js';
import { classesClearDefinition, handleClassesClear } from '../src/commands/classes-clear.js';
import * as poolModule from '../src/database/pool.js';
import * as permissionsModule from '../src/shared/permissions.js';
import { ScheduleRepository } from '../src/scheduling/repositories/schedule.repository.js';
import { ReminderRepository } from '../src/scheduling/repositories/reminder.repository.js';
import { ScheduleService } from '../src/scheduling/services/schedule.service.js';
import type { ClearableClassOccurrence } from '../src/scheduling/types.js';

describe('Classes Clear (/classes-clear) Feature Test Suite', () => {
  const sampleGuildId = '1538571109430075432';
  const sampleAdminId = '910768180111224842';
  const otherUserId = '123456789012345678';

  let mockPool: { query: ReturnType<typeof vi.fn>; connect: ReturnType<typeof vi.fn> };
  let mockClient: { query: ReturnType<typeof vi.fn>; release: ReturnType<typeof vi.fn> };
  let scheduleRepo: ScheduleRepository;
  let reminderRepo: ReminderRepository;
  let scheduleService: ScheduleService;

  beforeEach(() => {
    vi.restoreAllMocks();

    mockClient = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      release: vi.fn(),
    };

    mockPool = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      connect: vi.fn().mockResolvedValue(mockClient),
    };

    vi.spyOn(poolModule, 'getPool').mockReturnValue(mockPool as unknown as Pool);
    scheduleRepo = new ScheduleRepository(mockPool as unknown as Pool);
    reminderRepo = new ReminderRepository(mockPool as unknown as Pool);
    scheduleService = new ScheduleService(mockPool as unknown as Pool, scheduleRepo, reminderRepo);
  });

  describe('1. Command Definition & Access Control', () => {
    it('defines /classes-clear with correct options and permissions', () => {
      expect(classesClearDefinition.name).toBe('classes-clear');
      const json = classesClearDefinition.toJSON();
      expect(json.description).toContain('Bulk clear upcoming class entries');
      expect(json.options).toHaveLength(3);

      const startOpt = json.options?.find((o) => o.name === 'start_date');
      expect(startOpt).toBeDefined();
      expect(startOpt?.required).toBe(false);

      const endOpt = json.options?.find((o) => o.name === 'end_date');
      expect(endOpt).toBeDefined();
      expect(endOpt?.required).toBe(false);

      const subOpt = json.options?.find((o) => o.name === 'subject');
      expect(subOpt).toBeDefined();
      expect(subOpt?.required).toBe(false);
    });

    it('rejects execution outside of a guild and replies ephemerally', async () => {
      const interaction = {
        guildId: null,
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleClassesClear(interaction);

      expect(interaction.reply).toHaveBeenCalledWith({
        content: 'This command can only be used inside a Discord server.',
        flags: MessageFlags.Ephemeral,
      });
    });

    it('rejects unauthorized non-staff members via checkStaffAuthorization', async () => {
      const interaction = {
        guildId: sampleGuildId,
        user: { id: otherUserId, tag: 'Intruder#0001' },
        reply: vi.fn().mockResolvedValue(undefined),
        deferReply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockImplementation(() => {
        throw new Error('You do not have permission to execute this staff command.');
      });

      await expect(handleClassesClear(interaction)).rejects.toThrow(
        'You do not have permission to execute this staff command.',
      );
      expect(interaction.deferReply).not.toHaveBeenCalled();
    });
  });

  describe('2. ScheduleService Preview & Date-Range Logic', () => {
    it("preserves today's final 5:00 PM class under the default date range", async () => {
      // Mock "now" as 2026-11-22T10:00:00Z (which is 15:30 IST on 22 Nov 2026)
      const mockNow = new Date('2026-11-22T10:00:00.000Z');
      vi.useFakeTimers();
      vi.setSystemTime(mockNow);

      const repoSpy = vi
        .spyOn(scheduleRepo, 'getClearableClasses')
        .mockImplementation(async (_guildId, fromDate, toDate) => {
          // Verify that fromDate is tomorrow 2026-11-23 00:00:00 IST (2026-11-22T18:30:00.000Z)
          expect(fromDate.toISOString()).toBe('2026-11-22T18:30:00.000Z');
          expect(toDate).toBeUndefined();
          return [];
        });

      const preview = await scheduleService.previewBulkClearClasses(sampleGuildId, {});
      expect(preview.isDefaultRange).toBe(true);
      expect(preview.startDateStr).toBe('2026-11-23');
      expect(repoSpy).toHaveBeenCalled();

      // Today's 5 PM class in IST is 2026-11-22T11:30:00.000Z, which is < fromDate (2026-11-22T18:30:00.000Z)
      const today5PmClassStart = new Date('2026-11-22T11:30:00.000Z');
      expect(today5PmClassStart.getTime()).toBeLessThan(preview.fromDate.getTime());

      vi.useRealTimers();
    });

    it('correctly filters classes for the Semester 1 range (2026-11-23 to 2026-12-03)', async () => {
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
        {
          occurrenceId: 'occ-2',
          eventId: 'ev-2',
          occurrenceDate: '2026-11-24',
          startTime: new Date('2026-11-24T11:30:00.000Z'),
          endTime: new Date('2026-11-24T12:30:00.000Z'),
          title: 'LANA || Live Doubt Clearing Session',
          eventType: 'tutorial',
          subjectCode: 'LANA',
          subjectName: 'Linear Algebra',
          isRecurring: false,
        },
      ];

      vi.spyOn(scheduleRepo, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(reminderRepo, 'countPendingJobsForOccurrences').mockResolvedValue(4);

      const preview = await scheduleService.previewBulkClearClasses(sampleGuildId, {
        startDate: '2026-11-23',
        endDate: '2026-12-03',
      });

      expect(preview.count).toBe(2);
      expect(preview.pendingRemindersCount).toBe(4);
      expect(preview.startDateStr).toBe('2026-11-23');
      expect(preview.endDateStr).toBe('2026-12-03');
    });

    it('validates date formats and rejects invalid start or end dates', async () => {
      await expect(
        scheduleService.previewBulkClearClasses(sampleGuildId, { startDate: 'invalid-date' }),
      ).rejects.toThrow('Invalid start date format');

      await expect(
        scheduleService.previewBulkClearClasses(sampleGuildId, { endDate: '2026/12/03' }),
      ).rejects.toThrow('Invalid end date format');

      await expect(
        scheduleService.previewBulkClearClasses(sampleGuildId, {
          startDate: '2026-12-05',
          endDate: '2026-12-01',
        }),
      ).rejects.toThrow(/cannot be earlier than start date/);
    });
  });

  describe('3. Database Repository Integrity (Classes Only & Tests Untouched)', () => {
    it('SQL query strictly selects only class types and excludes assessments', async () => {
      let executedSql = '';
      let executedParams: unknown[] = [];

      mockPool.query.mockImplementation(async (sql: string, params: unknown[]) => {
        executedSql = sql;
        executedParams = params;
        return { rows: [], rowCount: 0 };
      });

      const fromDate = new Date('2026-11-23T00:00:00.000Z');
      const toDate = new Date('2026-12-03T23:59:59.000Z');

      await scheduleRepo.getClearableClasses(sampleGuildId, fromDate, toDate, 'BDA');

      expect(executedSql).toContain("e.event_type IN ('lecture', 'tutorial', 'practical')");
      expect(executedSql).toContain("o.status != 'cancelled'");
      expect(executedSql).toContain("o.status != 'completed'");
      expect(executedSql).toContain('UPPER(s.code) = $4');
      expect(executedParams[0]).toBe(sampleGuildId);
      expect(executedParams[1]).toBe(fromDate);
      expect(executedParams[2]).toBe(toDate);
      expect(executedParams[3]).toBe('BDA');
    });

    it('bulkDeleteOccurrencesAndEvents deletes occurrences and only non-recurring orphaned events', async () => {
      const calls: { sql: string; params: unknown[] }[] = [];
      mockClient.query.mockImplementation(async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        return { rows: [{ id: '1' }], rowCount: 2 };
      });

      const occIds = ['occ-1', 'occ-2'];
      const eventIds = ['ev-1', 'ev-2'];

      const res = await scheduleRepo.bulkDeleteOccurrencesAndEvents(
        sampleGuildId,
        occIds,
        eventIds,
        mockClient,
      );

      expect(res.deletedOccurrences).toBe(2);
      expect(res.deletedEvents).toBe(2);

      // Verify occurrences deleted
      expect(calls[0]?.sql).toContain('DELETE FROM event_occurrences');
      expect(calls[0]?.params).toEqual([sampleGuildId, occIds]);

      // Verify non-recurring events deleted
      expect(calls[1]?.sql).toContain('DELETE FROM academic_events');
      expect(calls[1]?.sql).toContain('is_recurring = FALSE');
      expect(calls[1]?.sql).toContain('NOT EXISTS (');
      expect(calls[1]?.params).toEqual([sampleGuildId, eventIds]);
    });
  });

  describe('4. Transactional Execution & Reminders Cancellation', () => {
    it('executes cancellation of pending reminders and deletion within transaction', async () => {
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];

      vi.spyOn(scheduleRepo, 'getClearableClasses').mockResolvedValue(mockClasses);
      const cancelRemindersSpy = vi
        .spyOn(reminderRepo, 'cancelPendingJobsForOccurrences')
        .mockResolvedValue(2);
      const deleteOccurrencesSpy = vi
        .spyOn(scheduleRepo, 'bulkDeleteOccurrencesAndEvents')
        .mockResolvedValue({
          deletedOccurrences: 1,
          deletedEvents: 1,
        });
      const auditLogSpy = vi.spyOn(scheduleRepo, 'recordAuditLog').mockResolvedValue(undefined);

      const result = await scheduleService.executeBulkClearClasses(
        sampleGuildId,
        { startDate: '2026-11-23', endDate: '2026-12-03' },
        sampleAdminId,
      );

      expect(result.deletedOccurrencesCount).toBe(1);
      expect(result.cancelledRemindersCount).toBe(2);
      expect(result.deletedEventsCount).toBe(1);

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(cancelRemindersSpy).toHaveBeenCalledWith(
        ['occ-1'],
        mockClient,
        expect.stringContaining('Bulk clear classes'),
      );
      expect(deleteOccurrencesSpy).toHaveBeenCalledWith(
        sampleGuildId,
        ['occ-1'],
        ['ev-1'],
        mockClient,
      );
      expect(auditLogSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          guild_id: sampleGuildId,
          entity_type: 'event_occurrence',
          entity_id: 'occ-1',
          action: 'cancel',
          actor_id: sampleAdminId,
        }),
        mockClient,
      );
      expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('rolls back database transaction if deletion fails', async () => {
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];

      vi.spyOn(scheduleRepo, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(reminderRepo, 'cancelPendingJobsForOccurrences').mockResolvedValue(2);
      vi.spyOn(scheduleRepo, 'bulkDeleteOccurrencesAndEvents').mockRejectedValue(
        new Error('Database deadlock / connection lost'),
      );

      await expect(
        scheduleService.executeBulkClearClasses(
          sampleGuildId,
          { startDate: '2026-11-23', endDate: '2026-12-03' },
          sampleAdminId,
        ),
      ).rejects.toThrow('Database deadlock / connection lost');

      expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
      expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
      expect(mockClient.release).toHaveBeenCalled();
    });

    it('returns zero count idempotently if no classes match or already cleared', async () => {
      vi.spyOn(scheduleRepo, 'getClearableClasses').mockResolvedValue([]);

      const result = await scheduleService.executeBulkClearClasses(
        sampleGuildId,
        { startDate: '2026-11-23', endDate: '2026-12-03' },
        sampleAdminId,
      );

      expect(result.deletedOccurrencesCount).toBe(0);
      expect(result.cancelledRemindersCount).toBe(0);
      expect(result.deletedEventsCount).toBe(0);
      expect(mockClient.query).not.toHaveBeenCalledWith('BEGIN');
    });
  });

  describe('5. Interactive Discord Command Flow (/classes-clear)', () => {
    const createMockCommandInteraction = (
      options: {
        startDate?: string;
        endDate?: string;
        subject?: string;
      } = {},
    ) => {
      let collectedHandler: ((btn: ButtonInteraction) => Promise<void>) | null = null;
      let endHandler: ((_collected: unknown, reason: string) => Promise<void>) | null = null;

      const mockCollector = {
        on: vi.fn((event: string, handler: unknown) => {
          if (event === 'collect')
            collectedHandler = handler as (btn: ButtonInteraction) => Promise<void>;
          if (event === 'end')
            endHandler = handler as (_collected: unknown, reason: string) => Promise<void>;
          return mockCollector;
        }),
        stop: vi.fn((reason: string) => {
          if (endHandler) void endHandler(new Map(), reason);
        }),
      };

      const mockResponseMsg = {
        createMessageComponentCollector: vi.fn().mockReturnValue(mockCollector),
      };

      const editReplyMock = vi.fn().mockResolvedValue(mockResponseMsg);
      const deferReplyMock = vi.fn().mockResolvedValue(undefined);

      const interaction = {
        id: 'inter-12345',
        guildId: sampleGuildId,
        user: { id: sampleAdminId, tag: 'Admin#0001' },
        options: {
          getString: vi.fn((name: string) => {
            if (name === 'start_date') return options.startDate ?? null;
            if (name === 'end_date') return options.endDate ?? null;
            if (name === 'subject') return options.subject ?? null;
            return null;
          }),
        },
        deferReply: deferReplyMock,
        editReply: editReplyMock,
      } as unknown as ChatInputCommandInteraction;

      return {
        interaction,
        editReplyMock,
        triggerCollect: async (btn: ButtonInteraction) => {
          if (collectedHandler) await collectedHandler(btn);
        },
        triggerTimeout: async () => {
          if (endHandler) await endHandler(new Map(), 'time');
        },
      };
    };

    it('renders empty state embed when no classes match', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      vi.spyOn(ScheduleRepository.prototype, 'getClearableClasses').mockResolvedValue([]);

      const { interaction, editReplyMock } = createMockCommandInteraction({
        startDate: '2026-11-23',
        endDate: '2026-12-03',
      });

      await handleClassesClear(interaction);

      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: 'ℹ️ No Classes Found to Clear',
              }),
            }),
          ],
        }),
      );
    });

    it('renders confirmation preview and action buttons when classes exist', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];
      vi.spyOn(ScheduleRepository.prototype, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(ReminderRepository.prototype, 'countPendingJobsForOccurrences').mockResolvedValue(2);

      const { interaction, editReplyMock } = createMockCommandInteraction({
        startDate: '2026-11-23',
        endDate: '2026-12-03',
      });

      await handleClassesClear(interaction);

      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: '⚠️ Confirm Bulk Class Deletion',
              }),
            }),
          ],
          components: expect.arrayContaining([expect.anything()]),
        }),
      );
    });

    it('rejects confirmation attempts by another user with ephemeral warning', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];
      vi.spyOn(ScheduleRepository.prototype, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(ReminderRepository.prototype, 'countPendingJobsForOccurrences').mockResolvedValue(2);

      const { interaction, triggerCollect } = createMockCommandInteraction();
      await handleClassesClear(interaction);

      const intruderBtn = {
        user: { id: otherUserId },
        customId: 'classes_clear_confirm:inter-12345',
        reply: vi.fn().mockResolvedValue(undefined),
      };

      await triggerCollect(intruderBtn);

      expect(intruderBtn.reply).toHaveBeenCalledWith({
        content: expect.stringContaining('Only <@910768180111224842> can confirm or cancel'),
        flags: MessageFlags.Ephemeral,
      });
    });

    it('cancels deletion when Cancel button is clicked', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];
      vi.spyOn(ScheduleRepository.prototype, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(ReminderRepository.prototype, 'countPendingJobsForOccurrences').mockResolvedValue(2);

      const { interaction, editReplyMock, triggerCollect } = createMockCommandInteraction();
      await handleClassesClear(interaction);

      const cancelBtn = {
        user: { id: sampleAdminId },
        customId: 'classes_clear_cancel:inter-12345',
        update: vi.fn().mockResolvedValue(undefined),
      };

      await triggerCollect(cancelBtn);

      expect(cancelBtn.update).toHaveBeenCalled();
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: '🚫 Bulk Class Deletion Cancelled',
              }),
            }),
          ],
          components: [],
        }),
      );
    });

    it('executes deletion and returns success receipt when Confirm button is clicked', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];
      vi.spyOn(ScheduleRepository.prototype, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(ReminderRepository.prototype, 'countPendingJobsForOccurrences').mockResolvedValue(2);
      vi.spyOn(ReminderRepository.prototype, 'cancelPendingJobsForOccurrences').mockResolvedValue(
        2,
      );
      vi.spyOn(ScheduleRepository.prototype, 'bulkDeleteOccurrencesAndEvents').mockResolvedValue({
        deletedOccurrences: 1,
        deletedEvents: 1,
      });

      const { interaction, editReplyMock, triggerCollect } = createMockCommandInteraction({
        startDate: '2026-11-23',
        endDate: '2026-12-03',
      });
      await handleClassesClear(interaction);

      const confirmBtn = {
        user: { id: sampleAdminId },
        customId: 'classes_clear_confirm:inter-12345',
        update: vi.fn().mockResolvedValue(undefined),
      };

      await triggerCollect(confirmBtn);

      expect(confirmBtn.update).toHaveBeenCalled();
      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: '✅ Bulk Class Schedule Cleared',
              }),
            }),
          ],
          components: [],
        }),
      );
    });

    it('marks confirmation expired when 60-second timer elapses', async () => {
      vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
      const mockClasses: ClearableClassOccurrence[] = [
        {
          occurrenceId: 'occ-1',
          eventId: 'ev-1',
          occurrenceDate: '2026-11-23',
          startTime: new Date('2026-11-23T11:30:00.000Z'),
          endTime: new Date('2026-11-23T12:30:00.000Z'),
          title: 'BDA || Practical Session',
          eventType: 'practical',
          subjectCode: 'BDA',
          subjectName: 'Big Data Analytics',
          isRecurring: false,
        },
      ];
      vi.spyOn(ScheduleRepository.prototype, 'getClearableClasses').mockResolvedValue(mockClasses);
      vi.spyOn(ReminderRepository.prototype, 'countPendingJobsForOccurrences').mockResolvedValue(2);

      const { interaction, editReplyMock, triggerTimeout } = createMockCommandInteraction();
      await handleClassesClear(interaction);

      await triggerTimeout();

      expect(editReplyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: '⏳ Confirmation Expired',
              }),
            }),
          ],
          components: [],
        }),
      );
    });
  });
});
