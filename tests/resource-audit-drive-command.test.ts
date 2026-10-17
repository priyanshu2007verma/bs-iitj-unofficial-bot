import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleResourceAuditDrive } from '../src/commands/resource-audit-drive.js';
import * as permissionsModule from '../src/shared/permissions.js';
import * as credProviderModule from '../src/academic/services/drive-credential.provider.js';
import {
  DriveAuditService,
  type DriveAuditReport,
} from '../src/academic/services/drive-audit.service.js';
import { ChatInputCommandInteraction, MessageFlags } from 'discord.js';
import type { OAuth2Client } from 'google-auth-library';

describe('/resource-audit-drive Command Handler', () => {
  let mockInteraction: Record<string, unknown>;

  beforeEach(() => {
    vi.restoreAllMocks();

    mockInteraction = {
      guildId: 'test_guild_123',
      user: {
        id: 'user_staff_123',
        tag: 'StaffUser#0001',
      },
      reply: vi.fn().mockResolvedValue(undefined),
      deferReply: vi.fn().mockResolvedValue(undefined),
      editReply: vi.fn().mockResolvedValue(undefined),
    };
  });

  it('rejects execution when invoked in DMs (missing guildId)', async () => {
    mockInteraction.guildId = null;

    await handleResourceAuditDrive(mockInteraction as unknown as ChatInputCommandInteraction);

    expect(mockInteraction.reply).toHaveBeenCalledWith({
      content: '❌ This command can only be used inside a Discord server.',
      flags: MessageFlags.Ephemeral,
    });
    expect(mockInteraction.deferReply).not.toHaveBeenCalled();
  });

  it('enforces checkStaffAuthorization before deferring or making API calls', async () => {
    const authSpy = vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockImplementation(() => {
      throw new Error('You do not have permission to execute this staff command.');
    });

    await expect(
      handleResourceAuditDrive(mockInteraction as unknown as ChatInputCommandInteraction),
    ).rejects.toThrow('You do not have permission to execute this staff command.');

    expect(authSpy).toHaveBeenCalledWith(mockInteraction);
    expect(mockInteraction.deferReply).not.toHaveBeenCalled();
  });

  it('replies with error if Google Drive credentials are unavailable', async () => {
    vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
    vi.spyOn(credProviderModule, 'resolveGoogleDriveCredentials').mockReturnValue({
      status: 'disabled',
      reason: 'No Google Drive refresh token provided',
    });

    await handleResourceAuditDrive(mockInteraction as unknown as ChatInputCommandInteraction);

    expect(mockInteraction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(mockInteraction.editReply).toHaveBeenCalledWith({
      content: '❌ Google Drive integration is unavailable: No Google Drive refresh token provided',
    });
  });

  it('successfully executes audit, defers ephemerally, and sends summary embed with attachment', async () => {
    vi.spyOn(permissionsModule, 'checkStaffAuthorization').mockReturnValue(undefined);
    vi.spyOn(credProviderModule, 'resolveGoogleDriveCredentials').mockReturnValue({
      status: 'ready',
      client: {} as unknown as OAuth2Client,
      source: 'environment',
      rootFolderId: 'root_123',
    });

    const mockReport: DriveAuditReport = {
      timestamp: new Date().toISOString(),
      isComplete: true,
      isSafeForReview: true,
      paginationExhausted: true,
      unprocessedFilesCount: 0,
      rootValidation: { status: 'VALID_ACTIVE_ROOT', id: 'root_123', trashed: false },
      limitsExceeded: false,
      totalFoldersDiscovered: 2,
      totalFilesDiscovered: 4,
      failures: [],
      inaccessibleFolders: [],
      conflictingObservations: [],
      metadataDisagreements: [],
      discoveredNonFolderFileIds: ['1', '2', '3', '4'],
      reconciledFiles: [
        {
          id: '1',
          name: 'f1',
          mimeType: 'application/pdf',
          sizeBytes: 100,
          trashed: false,
          status: 'VERIFIED_INVENTORY_MATCH',
        },
        {
          id: '2',
          name: 'f2',
          mimeType: 'application/pdf',
          sizeBytes: 200,
          trashed: false,
          status: 'VERIFIED_INVENTORY_MATCH',
        },
        {
          id: '3',
          name: 'f3',
          mimeType: 'application/pdf',
          sizeBytes: 300,
          trashed: false,
          status: 'VERIFIED_INVENTORY_MATCH',
        },
        {
          id: '4',
          name: 'f4',
          mimeType: 'application/pdf',
          sizeBytes: 400,
          trashed: false,
          status: 'VERIFIED_INVENTORY_MATCH',
        },
      ],
    };

    vi.spyOn(DriveAuditService, 'runAudit').mockResolvedValue(mockReport);

    await handleResourceAuditDrive(mockInteraction as unknown as ChatInputCommandInteraction);

    expect(mockInteraction.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(mockInteraction.editReply).toHaveBeenCalledWith(
      expect.objectContaining({
        embeds: expect.any(Array),
        files: expect.any(Array),
      }),
    );

    const callArgs = (mockInteraction.editReply as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(callArgs.embeds.length).toBe(1);
    expect(callArgs.files.length).toBe(1);
    expect(callArgs.files[0].name).toMatch(/^drive-audit-report-\d+\.json$/);
  });
});
