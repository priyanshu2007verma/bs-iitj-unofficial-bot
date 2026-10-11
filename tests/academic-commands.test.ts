import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ChatInputCommandInteraction,
  GuildMember,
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

    return {
      guildId: sampleGuildId,
      user: { id: sampleUserId, tag: 'StaffUser#0001' },
      guild: { id: sampleGuildId, ownerId: 'owner-id' },
      member,
      options: {
        getString: vi.fn((key: string) => (options[key] as string) ?? null),
        getInteger: vi.fn((key: string) => (options[key] as number) ?? null),
      },
      reply: replyMock,
    } as unknown as ChatInputCommandInteraction;
  }

  describe('/subjects command', () => {
    it('fetches active subjects and renders an embed with select menu', async () => {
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

      expect(interaction.reply).toHaveBeenCalledTimes(1);
      const replyCall = (interaction.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(replyCall.embeds).toBeDefined();
      expect(replyCall.components).toBeDefined();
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
    it('queries published resources and displays paginated results', async () => {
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

      expect(interaction.reply).toHaveBeenCalledTimes(1);
      const replyCall = (interaction.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(replyCall.embeds[0].data.title).toContain('Academic Resource Hub');
    });
  });

  describe('/search command', () => {
    it('executes keyword search across titles and descriptions', async () => {
      const interaction = createMockInteraction({ query: 'lecture 1' });
      vi.spyOn(AcademicService.prototype, 'searchResources').mockResolvedValueOnce({
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      });

      await handleSearch(interaction);

      expect(interaction.reply).toHaveBeenCalledTimes(1);
      const replyCall = (interaction.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(replyCall.embeds[0].data.title).toContain('Search Results');
    });
  });

  describe('/resource-add command', () => {
    it('creates resource when authorized staff executes command', async () => {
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

      expect(interaction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          ephemeral: true,
          embeds: expect.any(Array),
        }),
      );
    });

    it('rejects /resource-add execution when regular member invokes it', async () => {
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
    });
  });

  describe('/resource-remove command', () => {
    it('deactivates resource when authorized staff executes command', async () => {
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

      expect(interaction.reply).toHaveBeenCalledWith(
        expect.objectContaining({
          ephemeral: true,
          embeds: expect.any(Array),
        }),
      );
    });

    it('rejects /resource-remove when unauthorized member invokes it', async () => {
      const interaction = createMockInteraction({ resource_id: 'res-to-remove' }, false);

      await expect(handleResourceRemove(interaction)).rejects.toThrowError(
        /You do not have permission to execute this staff command/,
      );
    });
  });
});
