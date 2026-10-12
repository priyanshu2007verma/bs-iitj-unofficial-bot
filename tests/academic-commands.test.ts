import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  PermissionsBitField,
} from 'discord.js';
import { handleSubjects } from '../src/commands/subjects.js';
import { handleResources } from '../src/commands/resources.js';
import { handleSearch } from '../src/commands/search.js';
import { handleResourceAdd } from '../src/commands/resource-add.js';
import { handleResourceRemove } from '../src/commands/resource-remove.js';
import { AcademicService } from '../src/academic/services/academic.service.js';

describe('Academic Slash Command Handlers', () => {
  const sampleGuildId = '123456789012345678';
  const sampleUserId = '987654321098765432';

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function createMockInteraction(options: Record<string, unknown> = {}, isStaff = true) {
    const bitfield = new PermissionsBitField();
    if (isStaff) {
      bitfield.add(PermissionFlagsBits.Administrator);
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
      guildId: sampleGuildId,
      user: { id: sampleUserId, tag: 'StaffUser#0001' },
      guild: { id: sampleGuildId, ownerId: 'owner-id' },
      member,
      deferred: false,
      replied: false,
      options: {
        getString: vi.fn((key: string) => (options[key] as string) ?? null),
        getInteger: vi.fn((key: string) => (options[key] as number) ?? null),
      },
      reply: replyMock,
      deferReply: deferReplyMock,
      editReply: editReplyMock,
    } as unknown as ChatInputCommandInteraction;
  }

  describe('/subjects command', () => {
    it('defers reply promptly and delivers subjects via editReply', async () => {
      const interaction = createMockInteraction();
      vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValueOnce([
        {
          id: 'sub-1',
          guildId: sampleGuildId,
          semester: 1,
          code: 'BDA',
          name: 'BDA',
          description: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      await handleSubjects(interaction);

      // Verifies prompt acknowledgement before database response
      expect(interaction.deferReply).toHaveBeenCalledTimes(1);
      expect(interaction.editReply).toHaveBeenCalledTimes(1);
      const editCall = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(editCall.embeds).toBeDefined();
      expect(editCall.components).toBeDefined();
    });

    it('rejects execution when used in DMs without guildId', async () => {
      const dmInteraction = {
        guildId: null,
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleSubjects(dmInteraction);

      expect(dmInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('inside a Discord server') }),
      );
    });
  });

  describe('/resources command', () => {
    it('defers reply promptly and delivers paginated resources via editReply', async () => {
      const interaction = createMockInteraction({ subject: 'BDA', page: 1 });
      vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
        items: [
          {
            id: 'res-1',
            guildId: sampleGuildId,
            subjectId: 'sub-1',
            title: 'BDA Lecture 1 Slides',
            description: 'Introduction',
            url: 'https://drive.google.com/file/d/12345',
            category: 'Slides',
            contributorId: sampleUserId,
            isPublished: true,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            subjectCode: 'BDA',
            subjectName: 'BDA',
          },
        ],
        total: 1,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      });

      await handleResources(interaction);

      expect(interaction.deferReply).toHaveBeenCalledTimes(1);
      expect(interaction.editReply).toHaveBeenCalledTimes(1);
      const editCall = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(editCall.embeds[0].data.title).toContain('Academic Resource Hub');
    });
  });

  describe('/search command', () => {
    it('defers reply promptly and delivers search results via editReply', async () => {
      const interaction = createMockInteraction({ query: 'lecture 1' });
      vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      });

      await handleSearch(interaction);

      expect(interaction.deferReply).toHaveBeenCalledTimes(1);
      expect(interaction.editReply).toHaveBeenCalledTimes(1);
      const editCall = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(editCall.embeds[0].data.title).toContain('Search Results');
    });
  });

  describe('/resource-add command', () => {
    it('defers reply ephemerally and creates resource via editReply for authorized staff', async () => {
      const interaction = createMockInteraction(
        {
          title: 'ATA Practice Problems',
          url: 'https://drive.google.com/file/d/ata-practice',
          subject: 'ATA',
          category: 'Practice',
          description: 'Midterm practice questions',
        },
        true, // isStaff = true
      );

      vi.spyOn(AcademicService.prototype, 'addResource').mockResolvedValueOnce({
        id: 'new-uuid',
        guildId: sampleGuildId,
        subjectId: 'sub-ata',
        title: 'ATA Practice Problems',
        description: 'Midterm practice questions',
        url: 'https://drive.google.com/file/d/ata-practice',
        category: 'Practice',
        contributorId: sampleUserId,
        isPublished: true,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await handleResourceAdd(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({
        flags: MessageFlags.Ephemeral,
      });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });

    it('rejects /resource-add execution when regular member invokes it without deferring', async () => {
      const interaction = createMockInteraction(
        {
          title: 'ATA Practice Problems',
          url: 'https://drive.google.com/file/d/ata-practice',
          subject: 'ATA',
          category: 'Practice',
        },
        false, // isStaff = false
      );

      await expect(handleResourceAdd(interaction)).rejects.toThrowError(
        /You do not have permission to execute this staff command/,
      );
      expect(interaction.deferReply).not.toHaveBeenCalled();
    });
  });

  describe('/resource-remove command', () => {
    it('defers reply ephemerally and deactivates resource via editReply for authorized staff', async () => {
      const interaction = createMockInteraction({ resource_id: 'res-to-remove' }, true);

      vi.spyOn(AcademicService.prototype, 'deactivateResource').mockResolvedValueOnce({
        id: 'res-to-remove',
        guildId: sampleGuildId,
        subjectId: 'sub-1',
        title: 'Outdated Resource',
        description: null,
        url: 'https://example.com',
        category: 'Notes',
        contributorId: sampleUserId,
        isPublished: true,
        isActive: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await handleResourceRemove(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({
        flags: MessageFlags.Ephemeral,
      });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });

    it('rejects /resource-remove when unauthorized member invokes it without deferring', async () => {
      const interaction = createMockInteraction({ resource_id: 'res-to-remove' }, false);

      await expect(handleResourceRemove(interaction)).rejects.toThrowError(
        /You do not have permission to execute this staff command/,
      );
      expect(interaction.deferReply).not.toHaveBeenCalled();
    });
  });

  describe('/class-add and /test-add creator ID propagation', () => {
    it('passes the initiating staff member Discord ID to ScheduleService.createEvent in /class-add', async () => {
      const { handleClassAdd } = await import('../src/commands/class-add.js');
      const { SubjectRepository } =
        await import('../src/academic/repositories/subject.repository.js');
      const { ScheduleService } = await import('../src/scheduling/services/schedule.service.js');

      const interaction = createMockInteraction(
        {
          subject: 'BDA',
          title: 'Algorithms Lecture',
          start_date: '2026-10-15',
          time: '10:00',
          duration: 60,
          recurring: 'none',
        },
        true,
      );

      vi.spyOn(SubjectRepository.prototype, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: 'sub-bda-1',
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Big Data Analytics',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const createEventSpy = vi
        .spyOn(ScheduleService.prototype, 'createEvent')
        .mockResolvedValueOnce({
          event: {
            id: 'evt-1',
            guild_id: sampleGuildId,
            subject_id: 'sub-bda-1',
            title: 'Algorithms Lecture',
            description: null,
            event_type: 'lecture',
            is_recurring: false,
            recurrence_rule: null,
            start_time: new Date('2026-10-15T04:30:00.000Z'),
            end_time: new Date('2026-10-15T05:30:00.000Z'),
            location: null,
            meet_url: null,
            lead_time_minutes: [1440, 60],
            is_active: true,
            created_by: sampleUserId,
            created_at: new Date(),
            updated_at: new Date(),
          },
          occurrencesCount: 1,
        });

      await handleClassAdd(interaction);

      expect(createEventSpy).toHaveBeenCalledTimes(1);
      const passedInput = createEventSpy.mock.calls[0][0];
      expect(passedInput.created_by).toBe(sampleUserId);
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });

    it('passes the initiating staff member Discord ID to ScheduleService.createEvent in /test-add', async () => {
      const { handleTestAdd } = await import('../src/commands/test-add.js');
      const { SubjectRepository } =
        await import('../src/academic/repositories/subject.repository.js');
      const { ScheduleService } = await import('../src/scheduling/services/schedule.service.js');

      const interaction = createMockInteraction(
        {
          subject: 'LANA',
          type: 'quiz',
          title: 'Quiz 1 - Matrices',
          date: '2026-10-20',
          time: '14:00',
          duration: 45,
        },
        true,
      );

      vi.spyOn(SubjectRepository.prototype, 'getSubjectByCodeOrId').mockResolvedValueOnce({
        id: 'sub-lana-1',
        guildId: sampleGuildId,
        semester: 1,
        code: 'LANA',
        name: 'Linear Algebra',
        description: null,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const createEventSpy = vi
        .spyOn(ScheduleService.prototype, 'createEvent')
        .mockResolvedValueOnce({
          event: {
            id: 'evt-2',
            guild_id: sampleGuildId,
            subject_id: 'sub-lana-1',
            title: 'Quiz 1 - Matrices',
            description: null,
            event_type: 'quiz',
            is_recurring: false,
            recurrence_rule: null,
            start_time: new Date('2026-10-20T08:30:00.000Z'),
            end_time: new Date('2026-10-20T09:15:00.000Z'),
            location: null,
            meet_url: null,
            lead_time_minutes: [1440, 60],
            is_active: true,
            created_by: sampleUserId,
            created_at: new Date(),
            updated_at: new Date(),
          },
          occurrencesCount: 1,
        });

      await handleTestAdd(interaction);

      expect(createEventSpy).toHaveBeenCalledTimes(1);
      const passedInput = createEventSpy.mock.calls[0][0];
      expect(passedInput.created_by).toBe(sampleUserId);
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });
  });

  describe('Interactive Resource Dashboard UI Rendering', () => {
    it('renders descriptive button labels and respects Discord row limits', () => {
      const service = new AcademicService();
      const mockSubjects = [
        {
          id: 'sub-1',
          guildId: sampleGuildId,
          semester: 1,
          code: 'BDA',
          name: 'Big Data Analytics',
          description: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'sub-2',
          guildId: sampleGuildId,
          semester: 1,
          code: 'LANA',
          name: 'Linear Algebra',
          description: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const mockResult = {
        items: [
          {
            id: 'res-1',
            guildId: sampleGuildId,
            subjectId: 'sub-1',
            title: 'BDA Lecture 1 Slides',
            description: 'Introduction',
            url: 'https://drive.google.com/file/d/12345',
            category: 'Slides',
            contributorId: sampleUserId,
            isPublished: true,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            subjectCode: 'BDA',
            subjectName: 'Big Data Analytics',
          },
          {
            id: 'res-2',
            guildId: sampleGuildId,
            subjectId: 'sub-2',
            title: 'LANA Practice Problem Sheet',
            description: 'Week 1 problems',
            url: 'https://drive.google.com/file/d/67890',
            category: 'Notes',
            contributorId: sampleUserId,
            isPublished: true,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            subjectCode: 'LANA',
            subjectName: 'Linear Algebra',
          },
        ],
        total: 2,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      };

      const view = service.renderDashboardPage(mockResult, mockSubjects, {
        subject: 'BDA',
        category: 'Slides',
        page: 1,
        userId: sampleUserId,
      });

      // Check Discord action rows constraint (<= 5)
      expect(view.components.length).toBeLessThanOrEqual(5);

      // Check link buttons row has descriptive labels
      const linkRow = view.components[2] as ActionRowBuilder<ButtonBuilder>;
      expect(linkRow).toBeDefined();
      expect(linkRow.components.length).toBe(2);
      expect(
        linkRow.components[0]?.data && 'label' in linkRow.components[0].data
          ? linkRow.components[0].data.label
          : '',
      ).toBe('1. [Slides]');
      expect(
        linkRow.components[1]?.data && 'label' in linkRow.components[1].data
          ? linkRow.components[1].data.label
          : '',
      ).toBe('2. [Notes]');
    });

    it('renders empty state cleanly when zero items match', () => {
      const service = new AcademicService();
      const mockResult = {
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      };

      const view = service.renderDashboardPage(mockResult, [], {
        page: 1,
      });

      expect(view.embed.data.fields?.[0]?.name).toBe('No resources found');
      expect(view.components.length).toBeLessThanOrEqual(5);
    });
  });
});
