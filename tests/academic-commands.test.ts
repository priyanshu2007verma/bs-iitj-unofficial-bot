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
import { handleResourceReview } from '../src/commands/resource-review.js';
import { handleResourceRecover } from '../src/commands/resource-recover.js';
import { handleScheduleStatus } from '../src/commands/schedule-status.js';
import { setActiveSchedulerWorker, type SchedulerWorker } from '../src/scheduling/worker.js';
import { AcademicService } from '../src/academic/services/academic.service.js';
import { ResourceSubmissionRepository } from '../src/academic/repositories/resource-submission.repository.js';
import { GoogleDriveService } from '../src/academic/services/google-drive.service.js';
import { logger } from '../src/shared/logger.js';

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
      id: 'mock-interaction-id-123',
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
        getAttachment: vi.fn((key: string) => (options[key] as unknown) ?? null),
        getSubcommand: vi.fn(() => (options['subcommand'] as string) ?? 'queue'),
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
      vi.spyOn(AcademicService.prototype, 'listSubjects').mockResolvedValueOnce([
        {
          id: 'sub-1',
          guildId: sampleGuildId,
          code: 'BDA',
          name: 'Big Data Analytics',
          semester: 1,
          isActive: true,
          defaultRoleId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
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

    it('allows regular member to submit a valid resource URL which is staged with isStaffVerified: false', async () => {
      const interaction = createMockInteraction(
        {
          title: 'ATA Practice Problems',
          url: 'https://drive.google.com/file/d/ata-practice',
          subject: 'ATA',
          category: 'Practice',
        },
        false, // isStaff = false
      );

      const addResourceSpy = vi.spyOn(AcademicService.prototype, 'addResource').mockResolvedValueOnce({
        id: 'res-student-url-1',
        guildId: sampleGuildId,
        subjectId: 'sub-ata-uuid',
        title: 'ATA Practice Problems',
        description: null,
        url: 'https://drive.google.com/file/d/ata-practice',
        category: 'Practice',
        contributorId: sampleUserId,
        submitterRole: 'student',
        reviewStatus: 'pending',
        isPublished: false,
        isActive: true,
        driveFileId: null,
        categories: ['Practice'],
        isPotentialDuplicate: false,
        replacementStatus: 'none',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      await handleResourceAdd(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({
        flags: MessageFlags.Ephemeral,
      });
      expect(addResourceSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          guildId: sampleGuildId,
          subjectCodeOrId: 'ATA',
          title: 'ATA Practice Problems',
          url: 'https://drive.google.com/file/d/ata-practice',
          category: 'Practice',
          contributorId: sampleUserId,
          isStaffVerified: false,
        }),
      );
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringMatching(/Submitted for Moderation/),
              }),
            }),
          ],
        }),
      );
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

    it('rejects /resource-add when neither url nor file is supplied', async () => {
      const interaction = createMockInteraction(
        {
          title: 'Missing Links',
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      await handleResourceAdd(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Please provide either a `url` link or upload a document using `file`/),
        }),
      );
    });

    it('rejects /resource-add when both url and file are supplied (conflicting inputs)', async () => {
      const fakeAttachment = {
        name: 'test.pdf',
        size: 1024,
        url: 'https://cdn.discordapp.com/attachments/123/456/test.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Conflicting inputs',
          url: 'https://example.com/test',
          file: fakeAttachment,
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      await handleResourceAdd(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Conflicting input.*not both/),
        }),
      );
    });

    it('rejects attached file exceeding the maximum size limit (25 MB)', async () => {
      const oversizedAttachment = {
        name: 'giant-notes.pdf',
        size: 30 * 1024 * 1024, // 30 MB
        url: 'https://cdn.discordapp.com/attachments/123/456/giant-notes.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Large Notes',
          file: oversizedAttachment,
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      await handleResourceAdd(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/The attached file is too large.*25 MB/),
        }),
      );
    });

    it('rejects unsupported file extension', async () => {
      const exeAttachment = {
        name: 'script.exe',
        size: 5000,
        url: 'https://cdn.discordapp.com/attachments/123/456/script.exe',
        contentType: 'application/x-msdownload',
      };
      const interaction = createMockInteraction(
        {
          title: 'Dangerous file',
          file: exeAttachment,
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      await handleResourceAdd(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Unsupported file extension `\.exe`/),
        }),
      );
    });

    it('downloads valid file attachment and invokes submitFileResource successfully', async () => {
      const pdfAttachment = {
        name: 'LectureNotes.pdf',
        size: 1024,
        url: 'https://cdn.discordapp.com/attachments/123/456/LectureNotes.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Lecture 1 Slides',
          file: pdfAttachment,
          subject: 'BDA',
          category: 'Slides',
          description: 'Slides for chapter 1',
        },
        true,
      );

      const fakeFileContent = Buffer.from('%PDF-1.4 test pdf content');
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(fakeFileContent.buffer.slice(fakeFileContent.byteOffset, fakeFileContent.byteOffset + fakeFileContent.byteLength)),
      } as unknown as Response);

      const submitSpy = vi.spyOn(AcademicService.prototype, 'submitFileResource').mockResolvedValueOnce({
        status: 'approved',
        submissionId: 'sub-upload-uuid-1',
        resource: {
          id: 'res-catalog-uuid-1',
          guildId: sampleGuildId,
          subjectId: 'sub-bda-id',
          title: 'Lecture 1 Slides',
          description: 'Slides for chapter 1',
          url: 'https://drive.google.com/file/d/drive-file-abc/view',
          category: 'Slides',
          contributorId: sampleUserId,
          submitterRole: 'staff',
          reviewStatus: 'approved',
          syncStatus: 'synced',
          isPublished: true,
          isActive: true,
          driveFileId: 'drive-file-abc',
          isPotentialDuplicate: false,
          replacementStatus: 'none',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        driveFileId: 'drive-file-abc',
        message: 'Resource uploaded and published successfully.',
      });

      await handleResourceAdd(interaction);

      expect(fetchSpy).toHaveBeenCalled();
      expect(submitSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          guildId: sampleGuildId,
          subjectCodeOrId: 'BDA',
          title: 'Lecture 1 Slides',
          filename: 'LectureNotes.pdf',
          mimeType: 'application/pdf',
          isStaffVerified: true,
        }),
      );
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: expect.any(Array),
        }),
      );
    });

    it('allows regular member to upload document attachment which is staged with isStaffVerified: false', async () => {
      const pdfAttachment = {
        name: 'StudentCheatsheet.pdf',
        size: 2048,
        url: 'https://cdn.discordapp.com/attachments/123/456/StudentCheatsheet.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Student Midterm Cheatsheet',
          file: pdfAttachment,
          subject: 'BDA',
          category: 'Notes',
        },
        false, // regular member (isStaff = false)
      );

      const fakeFileContent = Buffer.from('%PDF-1.4 student cheatsheet content');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          fakeFileContent.buffer.slice(
            fakeFileContent.byteOffset,
            fakeFileContent.byteOffset + fakeFileContent.byteLength,
          ),
        ),
      } as unknown as Response);

      const submitSpy = vi.spyOn(AcademicService.prototype, 'submitFileResource').mockResolvedValueOnce({
        status: 'pending_review',
        submissionId: 'sub-student-pdf-1',
        resource: {
          id: 'res-student-pdf-1',
          guildId: sampleGuildId,
          subjectId: 'sub-bda-id',
          title: 'Student Midterm Cheatsheet',
          description: null,
          url: 'https://drive.google.com/file/d/drive-student-file/view',
          category: 'Notes',
          contributorId: sampleUserId,
          submitterRole: 'student',
          reviewStatus: 'pending',
          syncStatus: 'synced',
          isPublished: false,
          isActive: true,
          driveFileId: 'drive-student-file',
          isPotentialDuplicate: false,
          replacementStatus: 'none',
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        driveFileId: 'drive-student-file',
        message: 'Resource uploaded successfully and queued for staff moderation.',
      });

      await handleResourceAdd(interaction);

      expect(submitSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          guildId: sampleGuildId,
          subjectCodeOrId: 'BDA',
          title: 'Student Midterm Cheatsheet',
          filename: 'StudentCheatsheet.pdf',
          mimeType: 'application/pdf',
          isStaffVerified: false,
        }),
      );
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          embeds: [
            expect.objectContaining({
              data: expect.objectContaining({
                title: expect.stringMatching(/Queued for Staff Moderation/),
              }),
            }),
          ],
        }),
      );
    });

    it('handles download fetch failure safely with ephemeral error feedback', async () => {
      const pdfAttachment = {
        name: 'LectureNotes.pdf',
        size: 1024,
        url: 'https://cdn.discordapp.com/attachments/123/456/LectureNotes.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Lecture 1 Slides',
          file: pdfAttachment,
          subject: 'BDA',
          category: 'Slides',
        },
        true,
      );

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: false,
        status: 404,
      } as unknown as Response);

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Failed to download attachment from Discord/),
        }),
      );
    });

    it('handles staging recovery state when submitFileResource returns pending_verification', async () => {
      const pdfAttachment = {
        name: 'LectureNotes.pdf',
        size: 1024,
        url: 'https://cdn.discordapp.com/attachments/123/456/LectureNotes.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Lecture 1 Slides',
          file: pdfAttachment,
          subject: 'BDA',
          category: 'Slides',
        },
        true,
      );

      const validPdfBuf = Buffer.from('%PDF-1.4 test valid pdf');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(validPdfBuf.buffer.slice(validPdfBuf.byteOffset, validPdfBuf.byteOffset + validPdfBuf.byteLength)),
      } as unknown as Response);

      vi.spyOn(AcademicService.prototype, 'submitFileResource').mockResolvedValueOnce({
        status: 'pending_verification',
        submissionId: 'recovery-sub-uuid',
        message: 'Network socket reset after upload',
        error: 'ECONNRESET',
        filename: 'LectureNotes.pdf',
      });

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/staged for staff recovery/),
        }),
      );
    });

    it('rejects PDF file when content does not contain valid PDF magic bytes', async () => {
      const fakePdf = {
        name: 'Spoofed.pdf',
        size: 500,
        url: 'https://cdn.discordapp.com/attachments/123/456/Spoofed.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Fake PDF',
          file: fakePdf,
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(Buffer.from('NOT A PDF FILE AT ALL').buffer),
      } as unknown as Response);

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/File signature verification failed.*PDF signature/),
        }),
      );
    });

    it('rejects DOCX file when content does not contain valid PK signature', async () => {
      const fakeDocx = {
        name: 'Corrupt.docx',
        size: 500,
        url: 'https://cdn.discordapp.com/attachments/123/456/Corrupt.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
      const interaction = createMockInteraction(
        {
          title: 'Fake Docx',
          file: fakeDocx,
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(Buffer.from('NOT A ZIP OR DOCX').buffer),
      } as unknown as Response);

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/File signature verification failed.*ZIP\/Office package/),
        }),
      );
    });

    it('rejects text file when content contains disguised binary null bytes', async () => {
      const fakeText = {
        name: 'notes.txt',
        size: 100,
        url: 'https://cdn.discordapp.com/attachments/123/456/notes.txt',
        contentType: 'text/plain',
      };
      const interaction = createMockInteraction(
        {
          title: 'Binary disguised as text',
          file: fakeText,
          subject: 'BDA',
          category: 'Notes',
        },
        true,
      );

      const bufferWithNull = Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x00, 0x6f]);
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(
          bufferWithNull.buffer.slice(
            bufferWithNull.byteOffset,
            bufferWithNull.byteOffset + bufferWithNull.byteLength,
          ),
        ),
      } as unknown as Response);

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/File signature verification failed.*null bytes/),
        }),
      );
    });

    it('handles Google Drive 403 or quota exhaustion failures cleanly', async () => {
      const pdfAttachment = {
        name: 'LectureNotes.pdf',
        size: 1024,
        url: 'https://cdn.discordapp.com/attachments/123/456/LectureNotes.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Lecture 1 Slides',
          file: pdfAttachment,
          subject: 'BDA',
          category: 'Slides',
        },
        true,
      );

      const validPdfBuf = Buffer.from('%PDF-1.4 test valid pdf');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(validPdfBuf.buffer.slice(validPdfBuf.byteOffset, validPdfBuf.byteOffset + validPdfBuf.byteLength)),
      } as unknown as Response);

      vi.spyOn(AcademicService.prototype, 'submitFileResource').mockResolvedValueOnce({
        status: 'upload_failed',
        submissionId: 'quota-sub-uuid',
        message: 'Google Drive storage quota exceeded or access denied (403 Forbidden).',
        errorCode: 'QUOTA_EXCEEDED',
        statusCode: 403,
      });

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Upload failed: Google Drive storage quota exceeded or access denied/),
        }),
      );
    });

    it('handles catalog persistence failure after Drive upload without premature publishing', async () => {
      const pdfAttachment = {
        name: 'LectureNotes.pdf',
        size: 1024,
        url: 'https://cdn.discordapp.com/attachments/123/456/LectureNotes.pdf',
        contentType: 'application/pdf',
      };
      const interaction = createMockInteraction(
        {
          title: 'Lecture 1 Slides',
          file: pdfAttachment,
          subject: 'BDA',
          category: 'Slides',
        },
        true,
      );

      const validPdfBuf = Buffer.from('%PDF-1.4 test valid pdf');
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        arrayBuffer: vi.fn().mockResolvedValueOnce(validPdfBuf.buffer.slice(validPdfBuf.byteOffset, validPdfBuf.byteOffset + validPdfBuf.byteLength)),
      } as unknown as Response);

      vi.spyOn(AcademicService.prototype, 'submitFileResource').mockResolvedValueOnce({
        status: 'upload_failed',
        submissionId: 'orphan-drive-sub-uuid',
        message: 'File was uploaded to Drive (drive-123), but resource catalog record creation failed: Database constraint error. Staged for recovery.',
        errorCode: 'RESOURCE_CREATION_FAILED',
      });

      await handleResourceAdd(interaction);

      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Staged for recovery/),
        }),
      );
    });

    describe('pre-staging rejection structured logging and safety invariants', () => {
      it('rejects when neither url nor file is provided: logs MISSING_INPUT at input_validation, replies ephemerally, and never calls createSubmissionIntent or Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Empty Resource',
          subject: 'BDA',
          category: 'Notes',
        });

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Please provide either a `url` link or upload a document using `file`/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[MISSING_INPUT] at input_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            interactionId: expect.any(String),
            userId: sampleUserId,
            guildId: sampleGuildId,
            stage: 'input_validation',
            errorCode: 'MISSING_INPUT',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when both url and file are provided: logs CONFLICTING_INPUT at input_validation, replies ephemerally, and never calls createSubmissionIntent or Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Conflicting Resource',
          url: 'https://example.com/notes.pdf',
          file: {
            name: 'notes.pdf',
            size: 2048,
            url: 'https://cdn.discordapp.com/attachments/1/2/notes.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Conflicting input: please provide either a `url` link OR a `file` attachment, not both/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[CONFLICTING_INPUT] at input_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'input_validation',
            errorCode: 'CONFLICTING_INPUT',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when attachment size exceeds 25 MB before download: logs FILE_TOO_LARGE at attachment_validation, never calls fetch, createSubmissionIntent, or Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Giant File',
          file: {
            name: 'giant.pdf',
            size: 26 * 1024 * 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/giant.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/The attached file is too large \(26\.00 MB\)\. Maximum allowed upload size is 25 MB/),
          }),
        );

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[FILE_TOO_LARGE] at attachment_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_validation',
            errorCode: 'FILE_TOO_LARGE',
            sizeBytes: 26 * 1024 * 1024,
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when attachment metadata reports 0 bytes: logs EMPTY_FILE at attachment_validation, never calls fetch, createSubmissionIntent, or Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Empty File',
          file: {
            name: 'empty.pdf',
            size: 0,
            url: 'https://cdn.discordapp.com/attachments/1/2/empty.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/The attached file is empty \(0 bytes\)/),
          }),
        );

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[EMPTY_FILE] at attachment_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_validation',
            errorCode: 'EMPTY_FILE',
            sizeBytes: 0,
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when attachment has unsupported extension: logs UNSUPPORTED_EXTENSION at attachment_validation, never calls fetch, createSubmissionIntent, or Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Binary Executable',
          file: {
            name: 'malware.sh',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/malware.sh',
            contentType: 'text/x-sh',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Unsupported file extension `\.sh`/),
          }),
        );

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[UNSUPPORTED_EXTENSION] at attachment_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_validation',
            errorCode: 'UNSUPPORTED_EXTENSION',
            extension: '.sh',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when declared MIME type is not allowed: logs UNSUPPORTED_MIME at attachment_validation, never calls fetch, createSubmissionIntent, or Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Disguised Executable',
          file: {
            name: 'document.pdf',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/document.pdf',
            contentType: 'application/x-msdos-program',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Unsupported MIME type \(`application\/x-msdos-program`\)/),
          }),
        );

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[UNSUPPORTED_MIME] at attachment_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_validation',
            errorCode: 'UNSUPPORTED_MIME',
            declaredMime: 'application/x-msdos-program',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when Discord CDN fetch returns non-success: logs FETCH_FAILED at attachment_download with httpStatus, edits reply ephemerally, and never calls createSubmissionIntent', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Expired Link',
          file: {
            name: 'notes.pdf',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/notes.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
          ok: false,
          status: 404,
          statusText: 'Not Found',
        } as unknown as Response);

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Failed to download attachment from Discord/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[FETCH_FAILED] at attachment_download'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_download',
            errorCode: 'FETCH_FAILED',
            httpStatus: 404,
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when Discord CDN fetch times out: logs FETCH_TIMEOUT at attachment_download, edits reply ephemerally, and never calls createSubmissionIntent', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Laggy CDN',
          file: {
            name: 'notes.pdf',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/notes.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        const timeoutErr = new Error('The operation was aborted due to timeout');
        timeoutErr.name = 'TimeoutError';
        vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(timeoutErr);

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Network timeout or error while downloading attachment from Discord/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[FETCH_TIMEOUT] at attachment_download'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_download',
            errorCode: 'FETCH_TIMEOUT',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when downloaded buffer is empty (0 bytes): logs EMPTY_BUFFER at attachment_download, edits reply ephemerally, and never calls createSubmissionIntent', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Zero Byte Content',
          file: {
            name: 'zero.pdf',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/zero.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
          ok: true,
          arrayBuffer: vi.fn().mockResolvedValueOnce(new ArrayBuffer(0)),
        } as unknown as Response);

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/The downloaded file content is empty \(0 bytes\)/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[EMPTY_BUFFER] at attachment_download'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_download',
            errorCode: 'EMPTY_BUFFER',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when downloaded buffer exceeds 25 MB: logs BUFFER_TOO_LARGE at attachment_download, edits reply ephemerally, and never calls createSubmissionIntent', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Oversized Buffer',
          file: {
            name: 'huge.pdf',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/huge.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        const oversizedBuffer = Buffer.alloc(26 * 1024 * 1024);
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
          ok: true,
          arrayBuffer: vi.fn().mockResolvedValueOnce(oversizedBuffer.buffer),
        } as unknown as Response);

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/The downloaded file content exceeds the 25 MB limit/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[BUFFER_TOO_LARGE] at attachment_download'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'attachment_download',
            errorCode: 'BUFFER_TOO_LARGE',
            bufferLength: oversizedBuffer.length,
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when file magic bytes mismatch extension: logs INVALID_SIGNATURE at content_signature_validation, edits reply ephemerally, and never calls submitFileResource or createSubmissionIntent', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const submitSpy = vi.spyOn(AcademicService.prototype, 'submitFileResource');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Spoofed PDF',
          file: {
            name: 'spoofed.pdf',
            size: 500,
            url: 'https://cdn.discordapp.com/attachments/1/2/spoofed.pdf',
            contentType: 'application/pdf',
          },
          subject: 'BDA',
          category: 'Notes',
        });

        const fakeBytes = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04]);
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
          ok: true,
          arrayBuffer: vi.fn().mockResolvedValueOnce(fakeBytes.buffer),
        } as unknown as Response);

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/File signature verification failed.*PDF signature.*Upload rejected for security/),
          }),
        );

        expect(submitSpy).not.toHaveBeenCalled();
        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[INVALID_SIGNATURE] at content_signature_validation'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'content_signature_validation',
            errorCode: 'INVALID_SIGNATURE',
            extension: '.pdf',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects when subject is not found in server: logs SUBJECT_NOT_FOUND at subject_resolution with subjectCode, edits reply ephemerally, and never creates submission intent or uploads to Drive', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');
        const driveSpy = vi.spyOn(GoogleDriveService.prototype, 'uploadFile');

        const interaction = createMockInteraction({
          title: 'Missing Subject File',
          file: {
            name: 'notes.pdf',
            size: 1024,
            url: 'https://cdn.discordapp.com/attachments/1/2/notes.pdf',
            contentType: 'application/pdf',
          },
          subject: 'NONEXISTENT',
          category: 'Notes',
        });

        const validPdfBytes = new Uint8Array(Buffer.from('%PDF-1.4 test valid pdf'));
        vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
          ok: true,
          arrayBuffer: vi.fn().mockResolvedValueOnce(validPdfBytes.buffer),
        } as unknown as Response);

        vi.spyOn(AcademicService.prototype, 'submitFileResource').mockRejectedValueOnce(
          new Error('Subject "NONEXISTENT" not found in this server. Please pick an active subject (e.g. BDA, LANA, ATA, FSP).'),
        );

        await handleResourceAdd(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({
            content: expect.stringMatching(/Subject `NONEXISTENT` not found in this server/),
          }),
        );

        expect(intentSpy).not.toHaveBeenCalled();
        expect(driveSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[SUBJECT_NOT_FOUND] at subject_resolution'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'subject_resolution',
            errorCode: 'SUBJECT_NOT_FOUND',
            subjectCode: 'NONEXISTENT',
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('rejects execution in DMs: logs DM_NOT_SUPPORTED at guild_verification, replies ephemerally, and never calls deferReply or creates submission intent', async () => {
        const warnSpy = vi.spyOn(logger, 'warn');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');

        const dmInteraction = {
          id: 'dm-interaction-1',
          guildId: null,
          user: { id: sampleUserId, tag: 'DMUser#0001' },
          reply: vi.fn().mockResolvedValue(undefined),
          deferReply: vi.fn().mockResolvedValue(undefined),
        } as unknown as ChatInputCommandInteraction;

        await handleResourceAdd(dmInteraction);

        expect(dmInteraction.reply).toHaveBeenCalledWith({
          content: 'This command can only be used inside a Discord server.',
          flags: MessageFlags.Ephemeral,
        });
        expect(dmInteraction.deferReply).not.toHaveBeenCalled();
        expect(intentSpy).not.toHaveBeenCalled();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('[DM_NOT_SUPPORTED] at guild_verification'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'guild_verification',
            errorCode: 'DM_NOT_SUPPORTED',
            guildId: null,
            elapsedMs: expect.any(Number),
          }),
        );
      });

      it('handles interaction deferral failure: logs DEFER_REPLY_FAILED at interaction_deferral and propagates the error', async () => {
        const errorSpy = vi.spyOn(logger, 'error');
        const intentSpy = vi.spyOn(ResourceSubmissionRepository.prototype, 'createSubmissionIntent');

        const interaction = createMockInteraction();
        const deferError = new Error('DiscordAPIError[10062]: Unknown interaction');
        interaction.deferReply = vi.fn().mockRejectedValueOnce(deferError);

        await expect(handleResourceAdd(interaction)).rejects.toThrow(deferError);

        expect(intentSpy).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('failed to defer interaction reply'),
          expect.objectContaining({
            correlationId: expect.stringMatching(/^[a-f0-9-]{36}$/),
            stage: 'interaction_deferral',
            errorCode: 'DEFER_REPLY_FAILED',
            elapsedMs: expect.any(Number),
          }),
        );
      });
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

      // Check link buttons row has descriptive labels (Row 1: select, Row 2: cat 1-4, Row 3: cat 5-8, Row 4: link buttons)
      const linkRow = view.components[3] as ActionRowBuilder<ButtonBuilder>;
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

      // Row 2: Browse All, Search & My Submissions actions
      const actionRow = panel.components[1] as ActionRowBuilder<ButtonBuilder>;
      expect(actionRow.components).toHaveLength(3);
      expect((actionRow.components[0]?.data as { label?: string }).label).toBe('📚 Browse All');
      expect((actionRow.components[1]?.data as { label?: string }).label).toBe('🔍 Search');
      expect((actionRow.components[2]?.data as { label?: string }).label).toBe('📝 My Submissions');
    });

    it('renders the permanent home panel with dynamic subject counts when provided', () => {
      const service = new AcademicService();
      const counts = { BDA: 12, LANA: 5, ATA: 0, FSP: 8 };
      const panel = service.renderPermanentHomePanel(counts);

      const fields = panel.embed.data.fields ?? [];
      const fieldMap = Object.fromEntries(fields.map((f) => [f.name, f.value]));
      expect(fieldMap['📊 BDA']).toContain('**12** resources');
      expect(fieldMap['📐 LANA']).toContain('**5** resources');
      expect(fieldMap['💻 ATA']).toContain('**0** resources');
      expect(fieldMap['⚡ FSP']).toContain('**8** resources');
    });

    it('renders subject landing page with category buttons and course description', () => {
      const service = new AcademicService();
      const subject = {
        id: 'sub-bda',
        guildId: sampleGuildId,
        semester: 1,
        code: 'BDA',
        name: 'Basics of Data Analytics',
        description: 'Comprehensive introduction to data analytics concepts',
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const counts = { Notes: 4, Slides: 6, Assignments: 2, Books: 3, PYQs: 5, Practicals: 1, Videos: 0 };
      const page = service.renderSubjectLandingPage(subject, counts, sampleUserId);

      expect(page.embed.data.title).toContain('BDA — Basics of Data Analytics');
      expect(page.embed.data.description).toContain('Comprehensive introduction');
      expect(page.components).toHaveLength(3);

      // Row 1: Notes, Slides, Assignments, Books buttons
      const catRow1 = page.components[0] as ActionRowBuilder<ButtonBuilder>;
      expect(catRow1.components).toHaveLength(4);
      expect((catRow1.components[0]?.data as { label?: string }).label).toBe('Notes');
      expect((catRow1.components[1]?.data as { label?: string }).label).toBe('Slides');
      expect((catRow1.components[2]?.data as { label?: string }).label).toBe('Assignments');
      expect((catRow1.components[3]?.data as { label?: string }).label).toBe('Books');

      // Row 2: PYQs, Practicals, Videos buttons
      const catRow2 = page.components[1] as ActionRowBuilder<ButtonBuilder>;
      expect(catRow2.components).toHaveLength(3);
      expect((catRow2.components[0]?.data as { label?: string }).label).toBe('PYQs');
      expect((catRow2.components[1]?.data as { label?: string }).label).toBe('Practicals');
      expect((catRow2.components[2]?.data as { label?: string }).label).toBe('Videos');

      // Row 3: All BDA Resources, Search Course, Home
      const actionRow = page.components[2] as ActionRowBuilder<ButtonBuilder>;
      expect(actionRow.components).toHaveLength(3);
      expect((actionRow.components[0]?.data as { label?: string }).label).toBe('📚 All BDA Resources');
      expect((actionRow.components[1]?.data as { label?: string }).label).toBe('🔍 Search Course');
      expect((actionRow.components[2]?.data as { label?: string }).label).toBe('🏠 Home');
    });

    it('renders private My Submissions page with accurate statuses and sanitization', () => {
      const service = new AcademicService();
      const mockSubmissions = [
        {
          id: 'sub-1',
          idempotencyKey: 'key-1',
          guildId: sampleGuildId,
          contributorId: sampleUserId,
          subjectId: 'sub-bda',
          title: 'Lecture 1 Handwritten Notes',
          description: null,
          category: 'Notes',
          categories: ['Notes'],
          filename: 'L1_Notes.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 1024,
          contentSha256: 'sha-1',
          status: 'pending_review' as const,
          driveFileId: 'secret-drive-id-123',
          resourceId: null,
          isStaffVerified: false,
          failureReason: null,
          createdAt: new Date('2026-10-13T10:00:00Z'),
          updatedAt: new Date('2026-10-13T10:00:00Z'),
        },
        {
          id: 'sub-2',
          idempotencyKey: 'key-2',
          guildId: sampleGuildId,
          contributorId: sampleUserId,
          subjectId: 'sub-bda',
          title: 'Quiz 1 Solution Set',
          description: null,
          category: 'Assignments',
          categories: ['Assignments'],
          filename: 'Quiz1_Sol.pdf',
          mimeType: 'application/pdf',
          fileSizeBytes: 2048,
          contentSha256: 'sha-2',
          status: 'rejected' as const,
          driveFileId: 'secret-drive-id-456',
          resourceId: null,
          isStaffVerified: false,
          failureReason: 'Document contains solutions from unauthorized source',
          createdAt: new Date('2026-10-13T11:00:00Z'),
          updatedAt: new Date('2026-10-13T11:00:00Z'),
        },
      ];

      const view = service.renderMySubmissionsPage(mockSubmissions, 1, 1, 2, sampleUserId);

      expect(view.embed.data.title).toBe('📝 My Resource Submissions');
      expect(view.embed.data.fields).toHaveLength(2);

      // Verify privacy: Google Drive ID must NOT be displayed
      const fieldsJson = JSON.stringify(view.embed.data.fields);
      expect(fieldsJson).not.toContain('secret-drive-id-123');
      expect(fieldsJson).not.toContain('secret-drive-id-456');

      // Verify statuses
      expect(fieldsJson).toContain('Pending Staff Review');
      expect(fieldsJson).toContain('Rejected');
      expect(fieldsJson).toContain('Document contains solutions');
    });

    it('renders empty My Submissions page with helpful contribute guidance', () => {
      const service = new AcademicService();
      const view = service.renderMySubmissionsPage([], 1, 1, 0, sampleUserId);

      expect(view.embed.data.description).toContain('have not submitted any study resources yet');
      expect(view.embed.data.description).toContain('/resource-add');
      expect(view.components).toHaveLength(1);
      const actionRow = view.components[0] as ActionRowBuilder<ButtonBuilder>;
      expect((actionRow.components[0]?.data as { label?: string }).label).toBe('🏠 Home');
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

  describe('/resource-review command', () => {
    it('rejects execution when invoked by non-staff user without deferring', async () => {
      const nonStaffInteraction = createMockInteraction({}, false);

      await expect(handleResourceReview(nonStaffInteraction)).rejects.toThrow(
        'You do not have permission to execute this staff command.',
      );
      expect(nonStaffInteraction.deferReply).not.toHaveBeenCalled();
    });

    it('rejects execution when used in DMs without guildId', async () => {
      const dmInteraction = {
        guildId: null,
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleResourceReview(dmInteraction);

      expect(dmInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('inside a Discord server') }),
      );
    });

    describe('queue subcommand', () => {
      it('defers ephemerally, fetches pending items with guild scoping, and renders page', async () => {
        const interaction = createMockInteraction({ subcommand: 'queue', page: 1 });

        const countSpy = vi
          .spyOn(AcademicService.prototype, 'countPendingSubmissions')
          .mockResolvedValueOnce(3);
        const listSpy = vi
          .spyOn(AcademicService.prototype, 'listPendingSubmissions')
          .mockResolvedValueOnce([
            {
              id: 'res-pending-1',
              guildId: sampleGuildId,
              subjectId: 'sub-1',
              title: 'Pending Math Notes',
              description: 'Draft notes',
              url: 'https://drive.google.com/test',
              category: 'Notes',
              contributorId: 'contributor-123',
              isPublished: false,
              isActive: true,
              submitterRole: 'student',
              reviewStatus: 'pending',
              syncStatus: 'synced',
              isPotentialDuplicate: false,
              replacementStatus: 'none',
              createdAt: new Date(),
              updatedAt: new Date(),
              subjectCode: 'LANA',
              subjectName: 'Linear Algebra',
            },
          ]);

        await handleResourceReview(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(countSpy).toHaveBeenCalledWith(sampleGuildId, true);
        expect(listSpy).toHaveBeenCalledWith(sampleGuildId, true, 5, 0);

        expect(interaction.editReply).toHaveBeenCalledTimes(1);
        const editArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
        expect(editArg.embeds).toBeDefined();
        expect(editArg.embeds[0].data.title).toContain('Resource Moderation Queue');
      });
    });

    describe('approve subcommand', () => {
      it('rejects invalid resource UUID format before calling service', async () => {
        const interaction = createMockInteraction({
          subcommand: 'approve',
          resource_id: 'not-a-valid-uuid',
        });
        const approveSpy = vi.spyOn(AcademicService.prototype, 'approveSubmission');

        await handleResourceReview(interaction);

        expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
        expect(approveSpy).not.toHaveBeenCalled();
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({ content: expect.stringContaining('Invalid resource ID format') }),
        );
      });

      it('calls approveSubmission with reviewerId and renders success embed', async () => {
        const validUuid = '123e4567-e89b-12d3-a456-426614174000';
        const interaction = createMockInteraction({
          subcommand: 'approve',
          resource_id: validUuid,
        });

        const approveSpy = vi
          .spyOn(AcademicService.prototype, 'approveSubmission')
          .mockResolvedValueOnce({
            id: validUuid,
            guildId: sampleGuildId,
            subjectId: 'sub-1',
            title: 'Approved Data Notes',
            description: null,
            url: 'https://drive.google.com/view',
            category: 'Notes',
            contributorId: 'student-999',
            isPublished: true,
            isActive: true,
            submitterRole: 'student',
            reviewStatus: 'approved',
            reviewerId: sampleUserId,
            reviewedAt: new Date(),
            syncStatus: 'synced',
            isPotentialDuplicate: false,
            replacementStatus: 'none',
            createdAt: new Date(),
            updatedAt: new Date(),
            subjectCode: 'BDA',
            subjectName: 'Data Analytics',
          });

        await handleResourceReview(interaction);

        expect(approveSpy).toHaveBeenCalledWith(sampleGuildId, validUuid, sampleUserId, true);
        expect(interaction.editReply).toHaveBeenCalledTimes(1);
        const editArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
        expect(editArg.embeds[0].data.title).toContain('Resource Approved and Published');
        expect(editArg.embeds[0].data.description).toContain('Approved Data Notes');
      });

      it('surfaces service-level self-approval rejection safely without exposing raw stack', async () => {
        const validUuid = '123e4567-e89b-12d3-a456-426614174000';
        const interaction = createMockInteraction({
          subcommand: 'approve',
          resource_id: validUuid,
        });

        vi.spyOn(AcademicService.prototype, 'approveSubmission').mockRejectedValueOnce(
          new Error('Staff members cannot approve their own resource submissions.'),
        );

        await handleResourceReview(interaction);

        expect(interaction.editReply).toHaveBeenCalledWith({
          content: '❌ Staff members cannot approve their own resource submissions.',
        });
      });
    });

    describe('reject subcommand', () => {
      it('rejects invalid resource UUID format before calling service', async () => {
        const interaction = createMockInteraction({
          subcommand: 'reject',
          resource_id: 'bad-uuid',
          reason: 'Inappropriate content',
        });
        const rejectSpy = vi.spyOn(AcademicService.prototype, 'rejectSubmission');

        await handleResourceReview(interaction);

        expect(rejectSpy).not.toHaveBeenCalled();
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({ content: expect.stringContaining('Invalid resource ID format') }),
        );
      });

      it('rejects short or empty reason before calling service', async () => {
        const validUuid = '123e4567-e89b-12d3-a456-426614174000';
        const interaction = createMockInteraction({
          subcommand: 'reject',
          resource_id: validUuid,
          reason: 'bad', // under 5 chars
        });
        const rejectSpy = vi.spyOn(AcademicService.prototype, 'rejectSubmission');

        await handleResourceReview(interaction);

        expect(rejectSpy).not.toHaveBeenCalled();
        expect(interaction.editReply).toHaveBeenCalledWith(
          expect.objectContaining({ content: expect.stringContaining('at least 5 characters') }),
        );
      });

      it('calls rejectSubmission and renders rejection confirmation embed', async () => {
        const validUuid = '123e4567-e89b-12d3-a456-426614174000';
        const interaction = createMockInteraction({
          subcommand: 'reject',
          resource_id: validUuid,
          reason: 'Duplicate upload of existing lecture slides',
        });

        const rejectSpy = vi
          .spyOn(AcademicService.prototype, 'rejectSubmission')
          .mockResolvedValueOnce({
            id: validUuid,
            guildId: sampleGuildId,
            subjectId: 'sub-1',
            title: 'Duplicate Lecture Slides',
            description: null,
            url: 'https://drive.google.com/test',
            category: 'Slides',
            contributorId: 'student-999',
            isPublished: false,
            isActive: true,
            submitterRole: 'student',
            reviewStatus: 'rejected',
            reviewerId: sampleUserId,
            reviewedAt: new Date(),
            rejectionReason: 'Duplicate upload of existing lecture slides',
            syncStatus: 'synced',
            isPotentialDuplicate: false,
            replacementStatus: 'none',
            createdAt: new Date(),
            updatedAt: new Date(),
            subjectCode: 'FSP',
            subjectName: 'Foundations of Statistics',
          });

        await handleResourceReview(interaction);

        expect(rejectSpy).toHaveBeenCalledWith(
          sampleGuildId,
          validUuid,
          sampleUserId,
          'Duplicate upload of existing lecture slides',
          true,
        );
        expect(interaction.editReply).toHaveBeenCalledTimes(1);
        const editArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
        expect(editArg.embeds[0].data.title).toContain('Resource Submission Rejected');
        expect(editArg.embeds[0].data.description).toContain('Duplicate Lecture Slides');
      });

      it('surfaces error when resource is not found or already reviewed', async () => {
        const validUuid = '123e4567-e89b-12d3-a456-426614174000';
        const interaction = createMockInteraction({
          subcommand: 'reject',
          resource_id: validUuid,
          reason: 'Not valid resource content',
        });

        vi.spyOn(AcademicService.prototype, 'rejectSubmission').mockRejectedValueOnce(
          new Error('Pending resource not found or already reviewed.'),
        );

        await handleResourceReview(interaction);

        expect(interaction.editReply).toHaveBeenCalledWith({
          content: '❌ Pending resource not found or already reviewed.',
        });
      });
    });
  });

  describe('/resource-recover command', () => {
    it('rejects execution when invoked by non-staff user without deferring', async () => {
      const nonStaffInteraction = createMockInteraction({}, false);

      await expect(handleResourceRecover(nonStaffInteraction)).rejects.toThrow(
        'You do not have permission to execute this staff command.',
      );
      expect(nonStaffInteraction.deferReply).not.toHaveBeenCalled();
    });

    it('rejects execution when used in DMs without guildId', async () => {
      const dmInteraction = {
        guildId: null,
        reply: vi.fn().mockResolvedValue(undefined),
      } as unknown as ChatInputCommandInteraction;

      await handleResourceRecover(dmInteraction);

      expect(dmInteraction.reply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('inside a Discord server') }),
      );
    });

    it('rejects invalid submission UUID format when submission_id is provided', async () => {
      const interaction = createMockInteraction({
        submission_id: 'not-a-valid-uuid',
      });

      await handleResourceRecover(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('Invalid submission ID format') }),
      );
    });

    it('returns not found message when staged submission does not exist in server', async () => {
      const validUuid = '123e4567-e89b-12d3-a456-426614174000';
      const interaction = createMockInteraction({
        submission_id: validUuid,
      });

      vi.spyOn(AcademicService.prototype, 'getSubmissionById').mockResolvedValueOnce(null);

      await handleResourceRecover(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledWith(
        expect.objectContaining({ content: expect.stringContaining('was not found in this server') }),
      );
    });

    it('inspects single staged submission safely and renders detailed embed', async () => {
      const validUuid = '123e4567-e89b-12d3-a456-426614174000';
      const interaction = createMockInteraction({
        submission_id: validUuid,
      });

      vi.spyOn(AcademicService.prototype, 'getSubmissionById').mockResolvedValueOnce({
        id: validUuid,
        idempotencyKey: 'idemp-key-1',
        guildId: sampleGuildId,
        contributorId: 'student-123',
        subjectId: 'sub-math-1',
        title: 'Midterm Summary',
        description: 'Comprehensive notes',
        category: 'Notes',
        categories: ['Notes'],
        filename: 'summary.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: 1048576,
        contentSha256: 'a1b2c3d4e5f6',
        status: 'pending_verification',
        driveFileId: 'drive-confirmed-file-id',
        resourceId: null,
        isStaffVerified: false,
        failureReason: 'Upload timeout with Bearer xyz123 and key=sec456',
        createdAt: new Date('2026-10-13T10:00:00Z'),
        updatedAt: new Date('2026-10-13T10:00:00Z'),
      });

      await handleResourceRecover(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledTimes(1);
      const editArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const embed = editArg.embeds[0];

      expect(embed.data.title).toContain('Staged Submission Inspection — summary.pdf');
      expect(embed.data.fields).toBeDefined();

      // Check fields and sanitized failure reason
      const failureField = embed.data.fields.find((f: { name: string }) => f.name === 'Failure Detail');
      expect(failureField).toBeDefined();
      expect(failureField.value).toContain('Bearer [REDACTED]');
      expect(failureField.value).toContain('key=[REDACTED]');

      // Check safe Drive link
      const driveField = embed.data.fields.find((f: { name: string }) => f.name === 'Google Drive File');
      expect(driveField.value).toContain('drive-confirmed-file-id');
      expect(driveField.value).toContain('https://drive.google.com/file/d/drive-confirmed-file-id/view');
    });

    it('renders empty recovery queue clearly when no submissions need reconciliation', async () => {
      const interaction = createMockInteraction({ page: 1 });

      vi.spyOn(AcademicService.prototype, 'listSubmissionsForRecovery').mockResolvedValueOnce([]);

      await handleResourceRecover(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledTimes(1);
      const editArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const embed = editArg.embeds[0];

      expect(embed.data.description).toContain('No submissions currently require recovery or reconciliation');
      expect(editArg.components).toHaveLength(0);
    });

    it('renders paginated recovery queue with at most 5 items per page and safe bounds', async () => {
      const interaction = createMockInteraction({ page: 1 });

      const mockItems = Array.from({ length: 8 }, (_, i) => ({
        id: `sub-uuid-${i + 1}`,
        idempotencyKey: `key-${i + 1}`,
        guildId: sampleGuildId,
        contributorId: `student-${i + 1}`,
        subjectId: 'sub-bda-1',
        title: `Recoverable Item ${i + 1}`,
        description: null,
        category: 'Notes',
        categories: ['Notes'],
        filename: `file-${i + 1}.pdf`,
        mimeType: 'application/pdf',
        fileSizeBytes: 5000,
        contentSha256: `sha-${i + 1}`,
        status: (i % 2 === 0 ? 'pending_verification' : 'approved') as StagedSubmission['status'],
        driveFileId: i % 2 === 1 ? `drive-file-${i + 1}` : null,
        resourceId: null,
        isStaffVerified: false,
        failureReason: 'Socket hangup',
        createdAt: new Date('2026-10-13T12:00:00Z'),
        updatedAt: new Date('2026-10-13T12:00:00Z'),
      }));

      vi.spyOn(AcademicService.prototype, 'listSubmissionsForRecovery').mockResolvedValueOnce(mockItems);

      await handleResourceRecover(interaction);

      expect(interaction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(interaction.editReply).toHaveBeenCalledTimes(1);
      const editArg = (interaction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const embed = editArg.embeds[0];

      expect(embed.data.title).toContain('Recovery & Reconciliation Queue');
      expect(embed.data.fields).toHaveLength(5); // Capped at 5 items for page 1

      // Verify pagination buttons exist
      expect(editArg.components).toHaveLength(1);
      const row = editArg.components[0];
      expect(row.components).toHaveLength(2); // Prev & Next
      expect(row.components[0].data.disabled).toBe(true); // Prev disabled on page 1
      expect(row.components[1].data.disabled).toBe(false); // Next enabled on page 1 of 2
    });
  });

  describe('New Academic Categories (Books, PYQs, Practicals)', () => {
    it('accepts Books, PYQs, and Practicals in /resource-add choices and submits with correct category', async () => {
      for (const cat of ['Books', 'PYQs', 'Practicals'] as const) {
        const interaction = createMockInteraction(
          {
            title: `Sample ${cat} Resource`,
            url: 'https://drive.google.com/test',
            subject: 'LANA',
            category: cat,
          },
          true,
        );

        const createSpy = vi.spyOn(AcademicService.prototype, 'addResource').mockResolvedValueOnce({
          id: 'res-new-cat',
          guildId: sampleGuildId,
          subjectId: 'sub-lana',
          title: `Sample ${cat} Resource`,
          description: null,
          url: 'https://drive.google.com/test',
          category: cat,
          contributorId: sampleUserId,
          isPublished: true,
          isActive: true,
          submitterRole: 'staff',
          reviewStatus: 'approved',
          syncStatus: 'not_applicable',
          isPotentialDuplicate: false,
          replacementStatus: 'none',
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        await handleResourceAdd(interaction);

        expect(createSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            category: cat,
            subjectCodeOrId: 'LANA',
            isStaffVerified: true,
          }),
        );
      }
    });

    it('renders dashboard with all 8 categories across 2 action rows of 4 buttons', () => {
      const service = new AcademicService();
      const mockResult = {
        items: [],
        total: 0,
        page: 1,
        pageSize: 5,
        totalPages: 1,
      };

      const view = service.renderDashboardPage(mockResult, [{ id: 'sub-1', code: 'BDA', name: 'BDA', semester: 1, guildId: sampleGuildId, description: null, isActive: true, createdAt: new Date(), updatedAt: new Date() }], {
        subject: 'BDA',
        category: 'Books',
        page: 1,
        userId: sampleUserId,
      });

      // Row 0: Subject select
      // Row 1: All, Notes, Slides, Assignments
      // Row 2: Books, PYQs, Practicals, Videos
      // Row 3: Navigation row
      expect(view.components.length).toBe(4);
      const row1 = view.components[1] as ActionRowBuilder<ButtonBuilder>;
      const row2 = view.components[2] as ActionRowBuilder<ButtonBuilder>;

      expect(row1.components).toHaveLength(4);
      expect((row1.components[0]?.data as { label?: string }).label).toBe('All');
      expect((row1.components[1]?.data as { label?: string }).label).toBe('Notes');
      expect((row1.components[2]?.data as { label?: string }).label).toBe('Slides');
      expect((row1.components[3]?.data as { label?: string }).label).toBe('Assignments');

      expect(row2.components).toHaveLength(4);
      expect((row2.components[0]?.data as { label?: string }).label).toBe('Books');
      expect((row2.components[1]?.data as { label?: string }).label).toBe('PYQs');
      expect((row2.components[2]?.data as { label?: string }).label).toBe('Practicals');
      expect((row2.components[3]?.data as { label?: string }).label).toBe('Videos');

      // Books should be highlighted (ButtonStyle.Primary = 1)
      expect((row2.components[0]?.data as { style?: number }).style).toBe(1);
    });
  });
});
