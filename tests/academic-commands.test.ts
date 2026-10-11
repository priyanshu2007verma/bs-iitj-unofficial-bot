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
});
