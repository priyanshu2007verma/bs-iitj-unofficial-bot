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
import { handleScheduleStatus } from '../src/commands/schedule-status.js';
import { setActiveSchedulerWorker, type SchedulerWorker } from '../src/scheduling/worker.js';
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
        getChannel: vi.fn((key: string) => (options[key] as unknown) ?? null),
        getRole: vi.fn((key: string) => (options[key] as unknown) ?? null),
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

    it('rejects duplicate resource URL under the same subject with a friendly error', async () => {
      const interaction = createMockInteraction(
        {
          title: 'Duplicate Slides',
          url: 'https://drive.google.com/file/d/ata-practice',
          subject: 'ATA',
          category: 'Slides',
        },
        true,
      );

      vi.spyOn(AcademicService.prototype, 'addResource').mockRejectedValueOnce(
        new Error(
          'A resource with this URL already exists under ATA (Algorithmic Thinking and its Applications): "ATA Practice Problems".',
        ),
      );

      await expect(handleResourceAdd(interaction)).rejects.toThrow(
        /A resource with this URL already exists under ATA/,
      );
    });
  });

  describe('/resource-remove command', () => {
    const validUuid = '123e4567-e89b-12d3-a456-426614174000';

    it('defers reply ephemerally and deactivates resource via editReply for authorized staff', async () => {
      const interaction = createMockInteraction({ resource_id: validUuid }, true);

      vi.spyOn(AcademicService.prototype, 'deactivateResource').mockResolvedValueOnce({
        id: validUuid,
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

    it('rejects invalid UUID formats such as "123" and "bda" without accessing database', async () => {
      const invalidIds = ['123', 'bda', 'not-a-valid-uuid-string'];
      const deactivateSpy = vi.spyOn(AcademicService.prototype, 'deactivateResource');

      for (const invalidId of invalidIds) {
        const interaction = createMockInteraction({ resource_id: invalidId }, true);
        await handleResourceRemove(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({
          flags: MessageFlags.Ephemeral,
        });
        expect(interaction.editReply).toHaveBeenCalledWith({
          content: expect.stringContaining('Invalid resource ID format'),
        });
      }

      expect(deactivateSpy).not.toHaveBeenCalled();
    });

    it('retains safe error behavior when a valid UUID for a non-existent resource is provided', async () => {
      const interaction = createMockInteraction({ resource_id: validUuid }, true);

      vi.spyOn(AcademicService.prototype, 'deactivateResource').mockRejectedValueOnce(
        new Error(`Active resource with ID "${validUuid}" not found in this server.`),
      );

      await expect(handleResourceRemove(interaction)).rejects.toThrow(/not found in this server/);
    });

    it('rejects /resource-remove when unauthorized member invokes it without deferring', async () => {
      const interaction = createMockInteraction({ resource_id: validUuid }, false);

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

    it('passes target role ID to ScheduleService.createEvent when role option is provided in /class-add', async () => {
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
          role: { id: 'role-123456789' },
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
            target_role_id: 'role-123456789',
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
      expect(passedInput.target_role_id).toBe('role-123456789');
    });

    it('passes target role ID to ScheduleService.createEvent when role option is provided in /test-add', async () => {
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
          role: { id: 'role-987654321' },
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
            target_role_id: 'role-987654321',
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
      expect(passedInput.target_role_id).toBe('role-987654321');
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
            subjectName: 'Basics of Data Analytics',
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
            subjectName: 'Linear Algebra and Numerical Analysis',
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

      // Verify active filter displays official subject name
      expect(view.embed.data.description).toContain('Basics of Data Analytics');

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

    it('renders the permanent home panel with subject buttons and browse/search actions', () => {
      const service = new AcademicService();
      const panel = service.renderPermanentHomePanel();

      expect(panel.embed.data.title).toContain('Academic Resource Hub');
      expect(panel.components).toHaveLength(2);

      // Verify all four official subject names are displayed in the embed fields
      const fields = panel.embed.data.fields ?? [];
      const fieldMap = Object.fromEntries(fields.map((f) => [f.name, f.value]));
      expect(fieldMap['📊 BDA']).toBe('Basics of Data Analytics');
      expect(fieldMap['📐 LANA']).toBe('Linear Algebra and Numerical Analysis');
      expect(fieldMap['💻 ATA']).toBe('Algorithmic Thinking and its Applications');
      expect(fieldMap['⚡ FSP']).toBe('Foundation of Statistics and Probability');

      // Row 1: BDA, LANA, ATA, FSP buttons
      const subjRow = panel.components[0] as ActionRowBuilder<ButtonBuilder>;
      expect(subjRow.components).toHaveLength(4);
      expect((subjRow.components[0]?.data as { label?: string }).label).toBe('BDA');
      expect((subjRow.components[1]?.data as { label?: string }).label).toBe('LANA');
      expect((subjRow.components[2]?.data as { label?: string }).label).toBe('ATA');
      expect((subjRow.components[3]?.data as { label?: string }).label).toBe('FSP');

      // Row 2: Browse All & Search actions
      const actionRow = panel.components[1] as ActionRowBuilder<ButtonBuilder>;
      expect(actionRow.components).toHaveLength(2);
      expect((actionRow.components[0]?.data as { label?: string }).label).toBe(
        '📚 Browse All Resources',
      );
      expect((actionRow.components[1]?.data as { label?: string }).label).toBe('🔍 Search Catalog');
    });

    it('renders subjects view with official full subject names', () => {
      const service = new AcademicService();
      const subjects = [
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
        {
          id: 'sub-2',
          guildId: sampleGuildId,
          semester: 1,
          code: 'FSP',
          name: 'FSP',
          description: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'sub-3',
          guildId: sampleGuildId,
          semester: 1,
          code: 'LANA',
          name: 'LANA',
          description: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'sub-4',
          guildId: sampleGuildId,
          semester: 1,
          code: 'ATA',
          name: 'ATA',
          description: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const view = service.renderSubjectsView(subjects);
      const fields = view.embed.data.fields ?? [];
      expect(fields.some((f) => f.name.includes('Basics of Data Analytics'))).toBe(true);
      expect(fields.some((f) => f.name.includes('Foundation of Statistics and Probability'))).toBe(
        true,
      );
      expect(fields.some((f) => f.name.includes('Linear Algebra and Numerical Analysis'))).toBe(
        true,
      );
      expect(fields.some((f) => f.name.includes('Algorithmic Thinking and its Applications'))).toBe(
        true,
      );
    });
  });

  describe('/resource-panel-setup command', () => {
    it('rejects execution by non-staff users', async () => {
      const { handleResourcePanelSetup } = await import('../src/commands/resource-panel-setup.js');
      const interaction = createMockInteraction({}, false);

      await expect(handleResourcePanelSetup(interaction)).rejects.toThrow(/permission/i);
    });

    it('defers reply promptly and posts/pins panel message idempotently', async () => {
      const { handleResourcePanelSetup } = await import('../src/commands/resource-panel-setup.js');
      const { GuildConfigRepository } =
        await import('../src/database/repositories/guild-config.repository.js');

      vi.spyOn(GuildConfigRepository.prototype, 'getGuildConfig').mockResolvedValueOnce({
        guildId: sampleGuildId,
        announcementsChannelId: null,
        resourcesChannelId: 'channel-res-123',
        classesChannelId: null,
        testsChannelId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      vi.spyOn(GuildConfigRepository.prototype, 'upsertGuildConfig').mockResolvedValueOnce({
        guildId: sampleGuildId,
        announcementsChannelId: null,
        resourcesChannelId: 'channel-res-123',
        classesChannelId: null,
        testsChannelId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const pinMock = vi.fn().mockResolvedValue(undefined);
      const fakeCreatedMsg = {
        id: 'msg-panel-1',
        url: 'https://discord.com/channels/123/456/msg-panel-1',
        pinned: true,
        pin: pinMock,
      };

      const sendMock = vi.fn().mockResolvedValue(fakeCreatedMsg);
      const permissionsMock = {
        has: vi.fn((_perm: bigint) => true),
      };

      const mockTextChannel = {
        id: 'channel-res-123',
        type: 0, // GuildText
        permissionsFor: vi.fn().mockReturnValue(permissionsMock),
        messages: {
          fetchPinned: vi.fn().mockResolvedValue(new Map()),
          fetch: vi.fn().mockResolvedValue(new Map()),
        },
        send: sendMock,
      };

      const interaction = createMockInteraction();
      const mockGuild = interaction.guild as unknown as Record<string, unknown>;
      mockGuild.channels = {
        fetch: vi.fn().mockResolvedValue(mockTextChannel),
      };
      mockGuild.members = {
        me: { id: 'bot-id-123' },
      };

      await handleResourcePanelSetup(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith(
        expect.objectContaining({ flags: MessageFlags.Ephemeral }),
      );
      expect(sendMock).toHaveBeenCalledTimes(1);
      expect(pinMock).toHaveBeenCalledTimes(1);
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });

    it('updates existing discovered panel message rather than sending a new message', async () => {
      const { handleResourcePanelSetup } = await import('../src/commands/resource-panel-setup.js');
      const { GuildConfigRepository } =
        await import('../src/database/repositories/guild-config.repository.js');

      vi.spyOn(GuildConfigRepository.prototype, 'getGuildConfig').mockResolvedValueOnce({
        guildId: sampleGuildId,
        announcementsChannelId: null,
        resourcesChannelId: 'channel-res-123',
        classesChannelId: null,
        testsChannelId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const existingMsg = {
        id: 'existing-panel-id',
        url: 'https://discord.com/channels/123/456/existing-panel-id',
        pinned: true,
        author: { id: 'bot-id-123' },
        embeds: [{ title: '📚 BS IIT Jodhpur — Academic Resource Hub' }],
        edit: vi.fn().mockResolvedValue(undefined),
      };

      const pinnedMap = new Map([['existing-panel-id', existingMsg]]);
      const sendMock = vi.fn();
      const permissionsMock = {
        has: vi.fn((_perm: bigint) => true),
      };

      const mockTextChannel = {
        id: 'channel-res-123',
        type: 0,
        permissionsFor: vi.fn().mockReturnValue(permissionsMock),
        messages: {
          fetchPinned: vi.fn().mockResolvedValue(pinnedMap),
          fetch: vi.fn().mockResolvedValue(new Map()),
        },
        send: sendMock,
      };

      const interaction = createMockInteraction();
      const mockGuild = interaction.guild as unknown as Record<string, unknown>;
      mockGuild.channels = {
        fetch: vi.fn().mockResolvedValue(mockTextChannel),
      };
      mockGuild.members = {
        me: { id: 'bot-id-123' },
      };

      await handleResourcePanelSetup(interaction);

      expect(existingMsg.edit).toHaveBeenCalledTimes(1);
      expect(sendMock).not.toHaveBeenCalled();
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });
  });

  describe('/schedule-status command', () => {
    it('rejects execution by non-staff users', async () => {
      const interaction = createMockInteraction({}, false);
      await expect(handleScheduleStatus(interaction)).rejects.toThrow();
    });

    it('rejects execution outside of a guild', async () => {
      const interaction = createMockInteraction();
      (interaction as unknown as Record<string, unknown>).guildId = null;

      await handleScheduleStatus(interaction);
      expect(interaction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: 'This command can only be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        }),
      );
    });

    it('renders accurate operational status and queue metrics when worker is running', async () => {
      const interaction = createMockInteraction();

      const mockWorker = {
        getStatus: vi.fn().mockReturnValue({
          isRunning: true,
          isProcessing: false,
          isProjecting: false,
          startedAt: new Date(Date.now() - 3600000),
          stoppedAt: null,
          lastTickStartedAt: new Date(Date.now() - 30000),
          lastSuccessfulTickAt: new Date(Date.now() - 28000),
          lastTickError: null,
          lastTickErrorAt: null,
          consecutiveTickErrors: 0,
          jobsProcessedLastTick: 2,
          totalJobsProcessed: 42,
          projection: {
            lastAttemptAt: new Date(Date.now() - 7200000),
            lastSuccessAt: new Date(Date.now() - 7200000),
            lastError: null,
            guildsProcessed: 3,
            totalGenerated: 18,
            failedGuilds: 0,
          },
        }),
      };
      setActiveSchedulerWorker(mockWorker as unknown as SchedulerWorker);

      // Mock database queries for ReminderRepository.getDeliveryStats
      const { setPoolInstance } = await import('../src/database/pool.js');
      const mockPool = {
        query: vi.fn().mockImplementation((sql: string) => {
          if (sql.includes('reminder_jobs')) {
            return Promise.resolve({
              rows: [
                {
                  pending_count: '5',
                  completed_count: '42',
                  failed_count: '1',
                  cancelled_count: '2',
                  channel_delivered_count: '40',
                  channel_failed_count: '2',
                },
              ],
            });
          }
          if (sql.includes('reminder_dm_deliveries')) {
            return Promise.resolve({
              rows: [
                {
                  delivered_count: '80',
                  failed_count: '3',
                  opted_out_count: '4',
                },
              ],
            });
          }
          return Promise.resolve({ rows: [] });
        }),
      };
      setPoolInstance(mockPool as unknown as import('pg').Pool);

      try {
        await handleScheduleStatus(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledTimes(1);

        const replyArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
        const embed = replyArg.embeds[0];
        expect(embed.data.title).toBe('📊 Academic Scheduling & Queue Health');
        expect(embed.data.description).toContain('Running (Active & Polling)');

        const fields = embed.data.fields;
        const fieldMap = Object.fromEntries(
          fields.map((f: { name: string; value: string }) => [f.name, f.value]),
        );
        expect(fieldMap['⚙️ Worker State']).toContain('Running (Active & Polling)');
        expect(fieldMap['📦 Total Jobs Claimed']).toBe('42');
        expect(fieldMap['⏳ Pending Queue Jobs']).toBe('5');
        expect(fieldMap['✅ Completed Queue Jobs']).toBe('42');
        expect(fieldMap['❌ Failed Queue Jobs']).toBe('1');
        expect(fieldMap['🚫 Cancelled Queue Jobs']).toBe('2');
        expect(fieldMap['🔁 Rolling 28-day Projection']).toContain('18 occurrences in 3 guild(s)');
      } finally {
        setActiveSchedulerWorker(null);
        setPoolInstance(null);
      }
    });

    it('renders warning state when worker has consecutive tick errors', async () => {
      const interaction = createMockInteraction();

      const mockWorker = {
        getStatus: vi.fn().mockReturnValue({
          isRunning: true,
          isProcessing: false,
          isProjecting: false,
          startedAt: new Date(Date.now() - 3600000),
          stoppedAt: null,
          lastTickStartedAt: new Date(Date.now() - 30000),
          lastSuccessfulTickAt: new Date(Date.now() - 600000),
          lastTickError: 'Database connection timeout on query',
          lastTickErrorAt: new Date(Date.now() - 10000),
          consecutiveTickErrors: 3,
          jobsProcessedLastTick: 0,
          totalJobsProcessed: 10,
          projection: {
            lastAttemptAt: null,
            lastSuccessAt: null,
            lastError: null,
            guildsProcessed: 0,
            totalGenerated: 0,
            failedGuilds: 0,
          },
        }),
      };
      setActiveSchedulerWorker(mockWorker as unknown as SchedulerWorker);

      const { setPoolInstance } = await import('../src/database/pool.js');
      const mockPool = {
        query: vi.fn().mockResolvedValue({ rows: [{}] }),
      };
      setPoolInstance(mockPool as unknown as import('pg').Pool);

      try {
        await handleScheduleStatus(interaction);

        const replyArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
        const embed = replyArg.embeds[0];
        expect(embed.data.description).toContain('Running with Errors (3 consecutive failures)');
        expect(embed.data.color).toBe(0xfee75c); // Warning color
      } finally {
        setActiveSchedulerWorker(null);
        setPoolInstance(null);
      }
    });
  });
});
