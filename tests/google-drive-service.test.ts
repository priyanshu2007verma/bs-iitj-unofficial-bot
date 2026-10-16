import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { OAuth2Client } from 'google-auth-library';
import { GoogleDriveService } from '../src/academic/services/google-drive.service.js';
import { loadConfig } from '../src/config/index.js';
import { logger } from '../src/shared/logger.js';

describe('GoogleDriveService (Phase 3A & 3B Read-Only Inspection)', () => {
  const baseValidEnv = {
    DISCORD_BOT_TOKEN: 'valid.discord.bot.token.example.value',
    DISCORD_APPLICATION_ID: '123456789012345678',
    DISCORD_DEVELOPMENT_GUILD_ID: '987654321098765432',
    NODE_ENV: 'test',
  };

  let mockClient: OAuth2Client;
  let requestMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockClient = new OAuth2Client('mock-client-id', 'mock-client-secret');
    requestMock = vi.fn();
    mockClient.request = requestMock;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Service Status and Configuration Handling', () => {
    it('returns unavailable status when Drive integration is disabled / unconfigured', () => {
      const service = new GoogleDriveService({
        status: 'disabled',
        reason: 'Google Drive environment variables are not configured',
      });

      const status = service.getStatus();
      expect(status.status).toBe('unavailable');
      if (status.status === 'unavailable') {
        expect(status.reason).toContain('not configured');
      }

      return Promise.all([
        service.getRootFolderMetadata().then((res) => {
          expect(res.success).toBe(false);
          if (!res.success) {
            expect(res.error.code).toBe('UNAVAILABLE');
          }
        }),
        service.listRootFolderFiles().then((res) => {
          expect(res.success).toBe(false);
          if (!res.success) {
            expect(res.error.code).toBe('UNAVAILABLE');
          }
        }),
      ]);
    });

    it('returns unavailable status when credentials are ready but root folder ID is missing', () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: undefined,
      });

      const status = service.getStatus();
      expect(status.status).toBe('unavailable');
      if (status.status === 'unavailable') {
        expect(status.reason).toContain('root folder ID is not configured');
      }
    });

    it('returns ready status when credentials and root folder ID are supplied', () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-folder-12345',
      });

      const status = service.getStatus();
      expect(status.status).toBe('ready');
      if (status.status === 'ready') {
        expect(status.rootFolderId).toBe('root-folder-12345');
        expect(status.source).toBe('environment');
      }
    });
  });

  describe('Root Folder Metadata Inspection (Phase 3B)', () => {
    it('retrieves and parses root folder metadata correctly', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'root-123',
          name: 'CHANCELLOR SHIBA — Resource Hub',
          mimeType: 'application/vnd.google-apps.folder',
          modifiedTime: '2026-10-13T10:00:00.000Z',
          webViewLink: 'https://drive.google.com/drive/folders/root-123',
          trashed: false,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.id).toBe('root-123');
        expect(res.data.name).toBe('CHANCELLOR SHIBA — Resource Hub');
        expect(res.data.mimeType).toBe('application/vnd.google-apps.folder');
        expect(res.data.modifiedTime).toBe('2026-10-13T10:00:00.000Z');
        expect(res.data.webViewLink).toBe('https://drive.google.com/drive/folders/root-123');
      }

      expect(requestMock).toHaveBeenCalledTimes(1);
      const call = requestMock.mock.calls[0]?.[0] as { url: string };
      expect(call.url).toContain('/files/root-123');
      expect(call.url).toContain(
        'fields=id%2Cname%2CmimeType%2CmodifiedTime%2CwebViewLink%2Ctrashed',
      );
    });

    it('returns NOT_FOUND if the root folder has been trashed', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'root-123',
          name: 'CHANCELLOR SHIBA — Resource Hub',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: true,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('NOT_FOUND');
        expect(res.error.message).toContain('trashed');
      }
    });

    it('handles absent optional metadata gracefully without crashing', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'root-123',
          name: 'Minimal Folder',
          mimeType: 'application/vnd.google-apps.folder',
          // modifiedTime and webViewLink omitted
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.id).toBe('root-123');
        expect(res.data.modifiedTime).toBeNull();
        expect(res.data.webViewLink).toBeNull();
      }
    });
  });

  describe('Root Folder Files Listing and Pagination (Phase 3B)', () => {
    it('lists non-trashed files directly inside the root folder', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          files: [
            {
              id: 'file-1',
              name: 'Syllabus.pdf',
              mimeType: 'application/pdf',
              modifiedTime: '2026-10-12T00:00:00Z',
              size: '102400',
              webViewLink: 'https://drive.google.com/file/d/file-1/view',
              trashed: false,
            },
            {
              id: 'subfolder-1',
              name: 'Lectures',
              mimeType: 'application/vnd.google-apps.folder',
              modifiedTime: '2026-10-11T00:00:00Z',
              webViewLink: 'https://drive.google.com/drive/folders/subfolder-1',
              trashed: false,
            },
            {
              id: 'file-trashed',
              name: 'Old.pdf',
              mimeType: 'application/pdf',
              trashed: true, // Should be ignored
            },
          ],
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.listRootFolderFiles();
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toHaveLength(2);

        expect(res.data[0]).toEqual({
          id: 'file-1',
          name: 'Syllabus.pdf',
          mimeType: 'application/pdf',
          modifiedTime: '2026-10-12T00:00:00Z',
          sizeBytes: 102400,
          webViewLink: 'https://drive.google.com/file/d/file-1/view',
          isFolder: false,
        });

        expect(res.data[1]).toEqual({
          id: 'subfolder-1',
          name: 'Lectures',
          mimeType: 'application/vnd.google-apps.folder',
          modifiedTime: '2026-10-11T00:00:00Z',
          sizeBytes: null,
          webViewLink: 'https://drive.google.com/drive/folders/subfolder-1',
          isFolder: true,
        });
      }

      const call = requestMock.mock.calls[0]?.[0] as { url: string };
      // Verify query restricts to configured parent and trashed = false
      expect(call.url).toContain(encodeURIComponent("'root-123' in parents and trashed = false"));
    });

    it('handles empty folders returning zero files', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          files: [],
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.listRootFolderFiles();
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toEqual([]);
      }
    });

    it('combines multiple pages accurately until nextPageToken is exhausted', async () => {
      // Page 1
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          nextPageToken: 'token-page-2',
          files: [
            {
              id: 'file-page-1',
              name: 'File 1.pdf',
              mimeType: 'application/pdf',
            },
          ],
        },
      });

      // Page 2
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          files: [
            {
              id: 'file-page-2',
              name: 'File 2.pdf',
              mimeType: 'application/pdf',
            },
          ],
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.listRootFolderFiles();
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toHaveLength(2);
        expect(res.data.map((f) => f.id)).toEqual(['file-page-1', 'file-page-2']);
      }

      expect(requestMock).toHaveBeenCalledTimes(2);
      const call2 = requestMock.mock.calls[1]?.[0] as { url: string };
      expect(call2.url).toContain('pageToken=token-page-2');
    });

    it('safely terminates pagination when encountering a repeated pageToken to prevent infinite loops', async () => {
      // Page 1 returns token-A
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          nextPageToken: 'token-cycle-A',
          files: [{ id: 'file-1', name: 'File 1', mimeType: 'text/plain' }],
        },
      });

      // Page 2 returns token-cycle-A again (simulating malformed/cycle response)
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          nextPageToken: 'token-cycle-A',
          files: [{ id: 'file-2', name: 'File 2', mimeType: 'text/plain' }],
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.listRootFolderFiles();
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data).toHaveLength(2);
      }
      expect(requestMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('Error Mapping and Secret Redaction', () => {
    it('maps 401 response to AUTH_ERROR', async () => {
      requestMock.mockRejectedValueOnce({
        response: { status: 401, data: { error: { message: 'Invalid Credentials' } } },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('AUTH_ERROR');
        expect(res.error.statusCode).toBe(401);
      }
    });

    it('maps 403 response to PERMISSION_DENIED', async () => {
      requestMock.mockRejectedValueOnce({
        response: {
          status: 403,
          data: { error: { message: 'The caller does not have permission' } },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('PERMISSION_DENIED');
        expect(res.error.statusCode).toBe(403);
      }
    });

    it('maps 404 response to NOT_FOUND', async () => {
      requestMock.mockRejectedValueOnce({
        response: { status: 404, data: { error: { message: 'File not found: root-123' } } },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('NOT_FOUND');
        expect(res.error.statusCode).toBe(404);
      }
    });

    it('maps 429 response to RATE_LIMITED', async () => {
      requestMock.mockRejectedValueOnce({
        response: { status: 429, data: { error: { message: 'User rate limit exceeded' } } },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.listRootFolderFiles();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('RATE_LIMITED');
        expect(res.error.statusCode).toBe(429);
      }
    });

    it('handles malformed API response object safely', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: 'non-object-string-response',
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('MALFORMED_RESPONSE');
      }
    });

    it('redacts tokens from error messages and logs', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');
      const SENSITIVE_TOKEN = 'ya29.a0AfH6SMB_secret_bearer_token_string';

      requestMock.mockRejectedValueOnce({
        response: {
          status: 401,
          data: { error: { message: `Authorization failed for Bearer ${SENSITIVE_TOKEN}` } },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-123',
      });

      const res = await service.getRootFolderMetadata();
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.message).not.toContain(SENSITIVE_TOKEN);
        expect(res.error.message).toContain('Bearer [REDACTED]');
      }

      const loggedCalls = JSON.stringify(warnSpy.mock.calls);
      expect(loggedCalls).not.toContain(SENSITIVE_TOKEN);
    });
  });

  describe('Environment Isolation for Local resource-hub-config.json', () => {
    let tempDir: string | undefined;
    const originalLocalAppData = process.env.LOCALAPPDATA;

    beforeEach(() => {
      tempDir = undefined;
    });

    afterEach(() => {
      process.env.LOCALAPPDATA = originalLocalAppData;
      if (tempDir && fs.existsSync(tempDir)) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    });

    it('reads resource-hub-config.json in development mode when GOOGLE_DRIVE_ROOT_FOLDER_ID is unset', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-hub-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json.json'),
        JSON.stringify({
          installed: { client_id: 'mock-id', client_secret: 'mock-secret' },
        }),
      );
      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({ refresh_token: '1//mock-refresh' }),
      );
      fs.writeFileSync(
        path.join(targetSubdir, 'resource-hub-config.json'),
        JSON.stringify({
          rootFolderId: 'resolved-hub-folder-from-file-456',
          rootFolderName: 'CHANCELLOR SHIBA — Resource Hub',
        }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const config = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'development',
      } as unknown as NodeJS.ProcessEnv);

      const service = new GoogleDriveService(config);
      const status = service.getStatus();
      expect(status.status).toBe('ready');
      if (status.status === 'ready') {
        expect(status.rootFolderId).toBe('resolved-hub-folder-from-file-456');
        expect(status.source).toBe('local_file');
      }
    });

    it('never reads resource-hub-config.json in production or test mode', () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-hub-test-'));
      const targetSubdir = path.join(tempDir, 'CHANCELLOR-SHIBA', 'google-drive');
      fs.mkdirSync(targetSubdir, { recursive: true });

      fs.writeFileSync(
        path.join(targetSubdir, 'client-secret.json.json'),
        JSON.stringify({
          installed: { client_id: 'mock-id', client_secret: 'mock-secret' },
        }),
      );
      fs.writeFileSync(
        path.join(targetSubdir, 'token.json'),
        JSON.stringify({ refresh_token: '1//mock-refresh' }),
      );
      fs.writeFileSync(
        path.join(targetSubdir, 'resource-hub-config.json'),
        JSON.stringify({
          rootFolderId: 'folder-should-not-be-read',
        }),
      );

      process.env.LOCALAPPDATA = tempDir;

      const prodConfig = loadConfig({
        ...baseValidEnv,
        NODE_ENV: 'production',
      } as unknown as NodeJS.ProcessEnv);

      const service = new GoogleDriveService(prodConfig);
      const status = service.getStatus();
      expect(status.status).toBe('unavailable');
    });
  });

  describe('Upload Service (Phase 3C)', () => {
    it('successfully uploads file using multipart format and sets configured root parent', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'uploaded-file-123',
          name: 'LectureNotes.pdf',
          mimeType: 'application/pdf',
          size: '1048576',
          modifiedTime: '2026-10-13T12:00:00Z',
          webViewLink: 'https://drive.google.com/file/d/uploaded-file-123/view',
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const samplePdfContent = Buffer.from('%PDF-1.4 Mock PDF Content');
      const res = await service.uploadFile({
        content: samplePdfContent,
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
        description: 'Week 1 lecture slides',
      });

      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.id).toBe('uploaded-file-123');
        expect(res.data.name).toBe('LectureNotes.pdf');
        expect(res.data.mimeType).toBe('application/pdf');
        expect(res.data.sizeBytes).toBe(1048576);
        expect(res.data.isFolder).toBe(false);
      }

      expect(requestMock).toHaveBeenCalledTimes(1);
      const call = requestMock.mock.calls[0]?.[0] as {
        url: string;
        method: string;
        headers: Record<string, string>;
        data: Buffer;
      };

      expect(call.method).toBe('POST');
      expect(call.url).toContain('/upload/drive/v3/files?uploadType=multipart');
      expect(call.headers['Content-Type']).toContain('multipart/related; boundary=');

      // Verify multipart payload contains root folder as parent and file description
      const payloadString = call.data.toString('utf8');
      expect(payloadString).toContain('"parents":["root-hub-folder-789"]');
      expect(payloadString).toContain('"name":"LectureNotes.pdf"');
      expect(payloadString).toContain('"description":"Week 1 lecture slides"');
      expect(payloadString).toContain('%PDF-1.4 Mock PDF Content');
    });

    it('rejects empty or whitespace-only filename', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('hello'),
        filename: '   ',
        mimeType: 'text/plain',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('INVALID_INPUT');
        expect(res.error.message).toContain('Filename must not be empty');
      }
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('rejects filename containing path traversal or directory separators', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const dangerousNames = [
        '../traversal.pdf',
        'sub/notes.pdf',
        'sub\\notes.pdf',
        '..\\secret.doc',
      ];

      for (const name of dangerousNames) {
        const res = await service.uploadFile({
          content: Buffer.from('hello'),
          filename: name,
          mimeType: 'application/pdf',
        });

        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.code).toBe('INVALID_INPUT');
          expect(res.error.message).toContain('path components');
        }
      }
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('rejects empty file content buffer', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.alloc(0),
        filename: 'Empty.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('INVALID_INPUT');
        expect(res.error.message).toContain('non-empty Buffer');
      }
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('rejects unsupported or unpermitted MIME types', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('executable binary code'),
        filename: 'malicious.exe',
        mimeType: 'application/x-msdownload',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('INVALID_INPUT');
        expect(res.error.message).toContain(
          'MIME type "application/x-msdownload" is not permitted',
        );
      }
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('rejects oversized files exceeding 25 MB limit', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      // 26 MB buffer
      const oversizedBuffer = Buffer.alloc(26 * 1024 * 1024);

      const res = await service.uploadFile({
        content: oversizedBuffer,
        filename: 'LargeVideo.zip',
        mimeType: 'application/zip',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('FILE_TOO_LARGE');
        expect(res.error.message).toContain('exceeds maximum limit');
      }
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('maps network timeouts and socket resets to UNCERTAIN_OUTCOME without blind retry', async () => {
      requestMock.mockRejectedValueOnce({
        code: 'ETIMEDOUT',
        message: 'connect ETIMEDOUT 142.250.190.42:443',
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('UNCERTAIN_OUTCOME');
        expect(res.error.message).toContain('Do not retry blindly');
      }
      // Strictly 1 attempt, no blind retry
      expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it('maps 403 quota error during upload to QUOTA_EXCEEDED with parsed reason', async () => {
      requestMock.mockRejectedValueOnce({
        response: {
          status: 403,
          data: {
            error: {
              errors: [
                {
                  reason: 'storageQuotaExceeded',
                  message: 'The user has exceeded their Drive storage quota.',
                },
              ],
              message: 'The user has exceeded their Drive storage quota.',
            },
          },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('QUOTA_EXCEEDED');
        expect(res.error.statusCode).toBe(403);
        expect(res.error.reason).toBe('storageQuotaExceeded');
      }
    });

    it('maps 403 permission error without quota reason to PERMISSION_DENIED', async () => {
      requestMock.mockRejectedValueOnce({
        response: {
          status: 403,
          data: {
            error: {
              errors: [
                { reason: 'forbidden', message: 'The user does not have sufficient permissions.' },
              ],
              message: 'The user does not have sufficient permissions.',
            },
          },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('PERMISSION_DENIED');
        expect(res.error.statusCode).toBe(403);
        expect(res.error.reason).toBe('forbidden');
      }
    });

    it('maps 403 userRateLimitExceeded to RATE_LIMITED', async () => {
      requestMock.mockRejectedValueOnce({
        response: {
          status: 403,
          data: {
            error: {
              errors: [{ reason: 'userRateLimitExceeded', message: 'User rate limit exceeded.' }],
              message: 'User rate limit exceeded.',
            },
          },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('RATE_LIMITED');
        expect(res.error.statusCode).toBe(403);
        expect(res.error.reason).toBe('userRateLimitExceeded');
      }
    });

    it('handles malformed success response with missing file id', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          // id omitted
          name: 'Notes.pdf',
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('MALFORMED_RESPONSE');
      }
    });

    it('maps 500 / 503 Google Drive server failure to API_ERROR without blind retry', async () => {
      requestMock.mockRejectedValueOnce({
        response: {
          status: 503,
          data: {
            error: {
              errors: [{ reason: 'backendError', message: 'Backend Error' }],
              message: 'Backend Error',
            },
          },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Notes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('API_ERROR');
        expect(res.error.statusCode).toBe(503);
        expect(res.error.reason).toBe('backendError');
      }
      expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it('distinguishes pre-transmission validation failures from post-transmission network drop', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      // 1. Pre-transmission: empty filename is definite client-side validation failure
      const preFail = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: '   ',
        mimeType: 'application/pdf',
      });
      expect(preFail.success).toBe(false);
      if (!preFail.success) {
        expect(preFail.error.code).toBe('INVALID_INPUT');
      }
      expect(requestMock).not.toHaveBeenCalled();

      // 2. Post-transmission: socket hang up is uncertain outcome
      requestMock.mockRejectedValueOnce(new Error('socket hang up'));
      const postFail = await service.uploadFile({
        content: Buffer.from('Content'),
        filename: 'Valid.pdf',
        mimeType: 'application/pdf',
      });
      expect(postFail.success).toBe(false);
      if (!postFail.success) {
        expect(postFail.error.code).toBe('UNCERTAIN_OUTCOME');
      }
      expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it('permits uploads with identical filenames without assuming duplicate content (no silent overwrite or deduplication)', async () => {
      // First upload
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-version-1',
          name: 'LectureNotes.pdf',
          mimeType: 'application/pdf',
        },
      });

      // Second upload with same name but different content
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-version-2',
          name: 'LectureNotes.pdf',
          mimeType: 'application/pdf',
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res1 = await service.uploadFile({
        content: Buffer.from('Version 1 notes'),
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
      });

      const res2 = await service.uploadFile({
        content: Buffer.from('Version 2 revised notes'),
        filename: 'LectureNotes.pdf',
        mimeType: 'application/pdf',
      });

      expect(res1.success).toBe(true);
      expect(res2.success).toBe(true);
      if (res1.success && res2.success) {
        expect(res1.data.id).toBe('file-version-1');
        expect(res2.data.id).toBe('file-version-2');
        // Both files exist as distinct Drive objects in the root folder
        expect(res1.data.id).not.toBe(res2.data.id);
      }
      expect(requestMock).toHaveBeenCalledTimes(2);
    });

    it('ensures upload error logger does not leak sensitive auth headers or file contents', async () => {
      const warnSpy = vi.spyOn(logger, 'warn');

      requestMock.mockRejectedValueOnce({
        response: {
          status: 401,
          data: {
            error: {
              message:
                'Invalid Credentials for Bearer secret-oauth-token-xyz123 and key=ai-secret-key-456',
            },
          },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('Super sensitive file content'),
        filename: 'SecretExam.pdf',
        mimeType: 'application/pdf',
      });

      expect(res.success).toBe(false);
      expect(warnSpy).toHaveBeenCalled();
      const loggedCalls = warnSpy.mock.calls;
      for (const call of loggedCalls) {
        const str = JSON.stringify(call);
        expect(str).not.toContain('secret-oauth-token-xyz123');
        expect(str).not.toContain('ai-secret-key-456');
        expect(str).not.toContain('Super sensitive file content');
      }
    });
  });

  describe('Subject Subfolder Resolution & Post-Upload Verification', () => {
    it('returns root folder ID when subject code is invalid or empty', async () => {
      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const resEmpty = await service.resolveOrCreateSubjectFolder('');
      expect(resEmpty.success).toBe(false);
      if (!resEmpty.success) {
        expect(resEmpty.error.code).toBe('INVALID_INPUT');
      }

      const resInvalid = await service.resolveOrCreateSubjectFolder('../traversal');
      expect(resInvalid.success).toBe(false);
      if (!resInvalid.success) {
        expect(resInvalid.error.code).toBe('INVALID_INPUT');
      }
      expect(requestMock).not.toHaveBeenCalled();
    });

    it('resolves existing subject folder and caches the result', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          files: [
            {
              id: 'folder-bda-123',
              name: 'BDA',
              mimeType: 'application/vnd.google-apps.folder',
            },
          ],
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res1 = await service.resolveOrCreateSubjectFolder('BDA');
      expect(res1.success).toBe(true);
      if (res1.success) {
        expect(res1.data.id).toBe('folder-bda-123');
        expect(res1.data.name).toBe('BDA');
      }

      // Second call should use cache, no additional API request
      const res2 = await service.resolveOrCreateSubjectFolder('bda');
      expect(res2.success).toBe(true);
      if (res2.success) {
        expect(res2.data.id).toBe('folder-bda-123');
      }
      expect(requestMock).toHaveBeenCalledTimes(1);
    });

    it('creates new subject subfolder when not found and caches it', async () => {
      // 1. Search returns empty
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: { files: [] },
      });
      // 2. Create returns created folder
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'folder-lana-456',
          name: 'LANA',
          mimeType: 'application/vnd.google-apps.folder',
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.resolveOrCreateSubjectFolder('LANA');
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.id).toBe('folder-lana-456');
        expect(res.data.name).toBe('LANA');
      }
      expect(requestMock).toHaveBeenCalledTimes(2);

      // Verify create request body
      const createCall = requestMock.mock.calls[1]![0];
      expect(createCall.data).toEqual({
        name: 'LANA',
        mimeType: 'application/vnd.google-apps.folder',
        parents: ['root-hub-folder-789'],
      });
    });

    it('retrieves file metadata with parents', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-123',
          name: 'Notes.pdf',
          mimeType: 'application/pdf',
          size: '1048576',
          parents: ['folder-bda-123'],
          trashed: false,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.getFileMetadata('file-123');
      expect(res.success).toBe(true);
      if (res.success) {
        expect(res.data.id).toBe('file-123');
        expect(res.data.name).toBe('Notes.pdf');
        expect(res.data.parents).toEqual(['folder-bda-123']);
        expect(res.data.sizeBytes).toBe(1048576);
      }
    });

    it('verifies uploaded file successfully when name and parent match', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-verify-1',
          name: 'Math101.pdf',
          mimeType: 'application/pdf',
          parents: ['folder-bda-123'],
          trashed: false,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const verifyRes = await service.verifyUploadedFile({
        fileId: 'file-verify-1',
        expectedName: 'Math101.pdf',
        expectedParentFolderId: 'folder-bda-123',
      });

      expect(verifyRes.success).toBe(true);
      if (verifyRes.success) {
        expect(verifyRes.data.verified).toBe(true);
        expect(verifyRes.data.file?.id).toBe('file-verify-1');
      }
    });

    it('fails verification if file is not found (404)', async () => {
      requestMock.mockRejectedValueOnce({
        response: {
          status: 404,
          data: { error: { message: 'File not found' } },
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const verifyRes = await service.verifyUploadedFile({
        fileId: 'non-existent-file',
        expectedName: 'Math101.pdf',
      });

      expect(verifyRes.success).toBe(true);
      if (verifyRes.success) {
        expect(verifyRes.data.verified).toBe(false);
        expect(verifyRes.data.reason).toContain('was not found in Google Drive');
      }
    });

    it('fails verification if file is trashed', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-trashed',
          name: 'Math101.pdf',
          mimeType: 'application/pdf',
          parents: ['folder-bda-123'],
          trashed: true,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const verifyRes = await service.verifyUploadedFile({
        fileId: 'file-trashed',
        expectedName: 'Math101.pdf',
      });

      expect(verifyRes.success).toBe(true);
      if (verifyRes.success) {
        expect(verifyRes.data.verified).toBe(false);
      }
    });

    it('fails verification if filename does not match', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-wrong-name',
          name: 'DifferentName.pdf',
          mimeType: 'application/pdf',
          parents: ['folder-bda-123'],
          trashed: false,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const verifyRes = await service.verifyUploadedFile({
        fileId: 'file-wrong-name',
        expectedName: 'Math101.pdf',
      });

      expect(verifyRes.success).toBe(true);
      if (verifyRes.success) {
        expect(verifyRes.data.verified).toBe(false);
        expect(verifyRes.data.reason).toContain('Filename mismatch');
      }
    });

    it('fails verification if parent folder does not match', async () => {
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-wrong-parent',
          name: 'Math101.pdf',
          mimeType: 'application/pdf',
          parents: ['wrong-parent-folder'],
          trashed: false,
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const verifyRes = await service.verifyUploadedFile({
        fileId: 'file-wrong-parent',
        expectedName: 'Math101.pdf',
        expectedParentFolderId: 'folder-bda-123',
      });

      expect(verifyRes.success).toBe(true);
      if (verifyRes.success) {
        expect(verifyRes.data.verified).toBe(false);
        expect(verifyRes.data.reason).toContain('Parent folder mismatch');
      }
    });

    it('uploads to resolved subject subfolder when subjectCode is supplied', async () => {
      // 1. Search for subfolder BDA returns existing folder
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          files: [
            {
              id: 'folder-bda-target',
              name: 'BDA',
              mimeType: 'application/vnd.google-apps.folder',
            },
          ],
        },
      });

      // 2. Upload file
      requestMock.mockResolvedValueOnce({
        status: 200,
        data: {
          id: 'file-subfolder-upload',
          name: 'Lecture1.pdf',
          mimeType: 'application/pdf',
          parents: ['folder-bda-target'],
        },
      });

      const service = new GoogleDriveService({
        status: 'ready',
        client: mockClient,
        source: 'environment',
        rootFolderId: 'root-hub-folder-789',
      });

      const res = await service.uploadFile({
        content: Buffer.from('PDF content here'),
        filename: 'Lecture1.pdf',
        mimeType: 'application/pdf',
        subjectCode: 'BDA',
      });

      expect(res.success).toBe(true);
      expect(requestMock).toHaveBeenCalledTimes(2);

      // Verify the multipart payload contained the resolved subfolder ID in parents
      const uploadCall = requestMock.mock.calls[1]![0];
      const payloadString = (uploadCall.data as Buffer).toString('utf8');
      expect(payloadString).toContain('"parents":["folder-bda-target"]');
    });
  });
});
