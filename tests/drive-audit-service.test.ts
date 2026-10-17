import { describe, it, expect, vi } from 'vitest';
import {
  DriveAuditService,
  computeIsSafeForReview,
  APPROVED_DB_FILE_IDS,
} from '../src/academic/services/drive-audit.service.js';
import type { OAuth2Client } from 'google-auth-library';

describe('DriveAuditService Orchestration Integration', () => {
  const ROOT_ID = 'test_root_folder_id';

  it('fails closed immediately and skips all file scans when root returns 404', async () => {
    const mockRequest = vi.fn().mockRejectedValue({
      code: 404,
      response: { status: 404 },
      message: 'File not found: test_root_folder_id',
    });

    const mockClient = {
      request: mockRequest,
    } as unknown as OAuth2Client;

    const report = await DriveAuditService.runAudit(mockClient, ROOT_ID);

    expect(report.isComplete).toBe(false);
    expect(report.isSafeForReview).toBe(false);
    expect(report.rootValidation.status).toBe('NOT_FOUND');
    expect(report.failures.length).toBeGreaterThan(0);
    // Crucial check: only Step 1 was executed (exactly 1 call to root files.get)
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(computeIsSafeForReview(report)).toBe(false);
  });

  it('fails closed immediately when root folder is in trash', async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: {
        id: ROOT_ID,
        name: 'Resource Hub Root',
        mimeType: 'application/vnd.google-apps.folder',
        trashed: true,
      },
    });

    const mockClient = {
      request: mockRequest,
    } as unknown as OAuth2Client;

    const report = await DriveAuditService.runAudit(mockClient, ROOT_ID);

    expect(report.isComplete).toBe(false);
    expect(report.isSafeForReview).toBe(false);
    expect(report.rootValidation.status).toBe('TRASHED');
    expect(report.rootValidation.trashed).toBe(true);
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('fails closed immediately when root folder is not a folder (invalid MIME type)', async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      data: {
        id: ROOT_ID,
        name: 'NotAFolder.pdf',
        mimeType: 'application/pdf',
        trashed: false,
      },
    });

    const mockClient = {
      request: mockRequest,
    } as unknown as OAuth2Client;

    const report = await DriveAuditService.runAudit(mockClient, ROOT_ID);

    expect(report.isComplete).toBe(false);
    expect(report.isSafeForReview).toBe(false);
    expect(report.rootValidation.status).toBe('INVALID_TYPE');
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('runs complete audit and reports isSafeForReview: true for clean 4-file inventory', async () => {
    const approvedIdsList = Array.from(APPROVED_DB_FILE_IDS);

    // Mock API requests:
    // 1. Root check -> active folder
    // 2. Listing of root children -> returns FSP subfolder and LANA subfolder
    // 3. Listing of FSP subfolder -> returns 3 files (Cartoon, ProbStat, ProbEng)
    // 4. Listing of LANA subfolder -> returns 1 file (Linear Algebra)
    // 5. Direct lookups for the 4 approved IDs
    const mockRequest = vi.fn().mockImplementation(async ({ url }: { url: string }) => {
      // 1. Root folder lookup
      if (url.includes(`/files/${ROOT_ID}`)) {
        return {
          data: {
            id: ROOT_ID,
            name: 'Root_Resource_Hub',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        };
      }

      // 2. List items in Root
      if (url.includes(encodeURIComponent(`'${ROOT_ID}' in parents`))) {
        return {
          data: {
            files: [
              {
                id: 'folder_fsp',
                name: 'FSP',
                mimeType: 'application/vnd.google-apps.folder',
                parents: [ROOT_ID],
                trashed: false,
              },
              {
                id: 'folder_lana',
                name: 'LANA',
                mimeType: 'application/vnd.google-apps.folder',
                parents: [ROOT_ID],
                trashed: false,
              },
            ],
          },
        };
      }

      // 3. List items in FSP
      if (url.includes(encodeURIComponent("'folder_fsp' in parents"))) {
        return {
          data: {
            files: [
              {
                id: approvedIdsList[0], // 1oTyBGJPSWNqPPjMWd2or2IM4JJ_Bo4rY
                name: 'Cartoon Guide.pdf',
                mimeType: 'application/pdf',
                parents: ['folder_fsp'],
                size: '1000',
                trashed: false,
              },
              {
                id: approvedIdsList[2], // 1R8rHNYbgNJ0pNtHwi_vwcYviBrGXsV62
                name: 'Probability Statistics.pdf',
                mimeType: 'application/pdf',
                parents: ['folder_fsp'],
                size: '2000',
                trashed: false,
              },
              {
                id: approvedIdsList[3], // 1ZTZpDcVXdM3ojC2iAV52CUy6Qqk_zZ2g
                name: 'Probability Engineers.pdf',
                mimeType: 'application/pdf',
                parents: ['folder_fsp'],
                size: '3000',
                trashed: false,
              },
            ],
          },
        };
      }

      // 4. List items in LANA
      if (url.includes(encodeURIComponent("'folder_lana' in parents"))) {
        return {
          data: {
            files: [
              {
                id: approvedIdsList[1], // 1zj-6feUoBlc6OA_EIUbSYrD7_36CLOX-
                name: 'Linear Algebra.pdf',
                mimeType: 'application/pdf',
                parents: ['folder_lana'],
                size: '4000',
                trashed: false,
              },
            ],
          },
        };
      }

      // 5. Direct lookups for each approved ID
      for (const id of approvedIdsList) {
        if (url.includes(`/files/${id}`)) {
          let folderParent = 'folder_fsp';
          let fileName = 'Cartoon Guide.pdf';
          if (id === approvedIdsList[1]) {
            folderParent = 'folder_lana';
            fileName = 'Linear Algebra.pdf';
          } else if (id === approvedIdsList[2]) {
            fileName = 'Probability Statistics.pdf';
          } else if (id === approvedIdsList[3]) {
            fileName = 'Probability Engineers.pdf';
          }

          return {
            data: {
              id,
              name: fileName,
              mimeType: 'application/pdf',
              parents: [folderParent],
              size: '1000',
              trashed: false,
            },
          };
        }
      }

      return { data: { files: [] } };
    });

    const mockClient = {
      request: mockRequest,
    } as unknown as OAuth2Client;

    const report = await DriveAuditService.runAudit(mockClient, ROOT_ID);

    expect(report.isComplete).toBe(true);
    expect(report.rootValidation.status).toBe('VALID_ACTIVE_ROOT');
    expect(report.failures.length).toBe(0);
    expect(report.inaccessibleFolders.length).toBe(0);
    expect(report.totalFoldersDiscovered).toBe(2);
    expect(report.totalFilesDiscovered).toBe(4);
    expect(report.reconciledFiles.length).toBe(4);
    expect(report.reconciledFiles.every((f) => f.status === 'VERIFIED_INVENTORY_MATCH')).toBe(true);
    expect(report.isSafeForReview).toBe(true);
  });

  it('flags UNKNOWN_EXTRA_FILE and sets isSafeForReview: false when an unapproved file is discovered', async () => {
    const mockRequest = vi.fn().mockImplementation(async ({ url }: { url: string }) => {
      if (url.includes(`/files/${ROOT_ID}`)) {
        return {
          data: {
            id: ROOT_ID,
            name: 'Root',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        };
      }
      if (url.includes(encodeURIComponent(`'${ROOT_ID}' in parents`))) {
        return {
          data: {
            files: [
              {
                id: 'extra_unknown_file',
                name: 'syllabus.pdf',
                mimeType: 'application/pdf',
                parents: [ROOT_ID],
                trashed: false,
              },
            ],
          },
        };
      }
      return { data: { files: [] } };
    });

    const mockClient = {
      request: mockRequest,
    } as unknown as OAuth2Client;

    const report = await DriveAuditService.runAudit(mockClient, ROOT_ID);

    expect(report.isSafeForReview).toBe(false);
    const extra = report.reconciledFiles.find((f) => f.id === 'extra_unknown_file');
    expect(extra).toBeDefined();
    expect(extra?.status).toBe('UNKNOWN_EXTRA_FILE');
  });

  it('handles multi-page pagination with nextPageToken cleanly', async () => {
    let callCount = 0;
    const mockRequest = vi.fn().mockImplementation(async ({ url }: { url: string }) => {
      if (url.includes(`/files/${ROOT_ID}`)) {
        return {
          data: {
            id: ROOT_ID,
            name: 'Root',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        };
      }
      if (url.includes(encodeURIComponent(`'${ROOT_ID}' in parents`))) {
        callCount++;
        if (callCount === 1) {
          return {
            data: {
              nextPageToken: 'token_page_2',
              files: [
                {
                  id: 'f1',
                  name: 'File1.pdf',
                  mimeType: 'application/pdf',
                  parents: [ROOT_ID],
                  trashed: false,
                },
              ],
            },
          };
        } else {
          return {
            data: {
              files: [
                {
                  id: 'f2',
                  name: 'File2.pdf',
                  mimeType: 'application/pdf',
                  parents: [ROOT_ID],
                  trashed: false,
                },
              ],
            },
          };
        }
      }
      return { data: { files: [] } };
    });

    const mockClient = {
      request: mockRequest,
    } as unknown as OAuth2Client;

    const report = await DriveAuditService.runAudit(mockClient, ROOT_ID);

    expect(report.paginationExhausted).toBe(true);
    expect(report.totalFilesDiscovered).toBe(2);
    expect(callCount).toBe(2);
  });
});
