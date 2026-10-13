import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import type { Config } from '../../config/index.js';
import {
  DriveCredentialResolution,
  resolveGoogleDriveCredentials,
} from './drive-credential.provider.js';
import { logger } from '../../shared/logger.js';

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string | null;
  sizeBytes?: number | null;
  webViewLink?: string | null;
  isFolder: boolean;
}

export interface DriveFolderMetadata {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string | null;
  webViewLink?: string | null;
}

export type DriveErrorCode =
  | 'UNAVAILABLE'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'AUTH_ERROR'
  | 'API_ERROR'
  | 'MALFORMED_RESPONSE'
  | 'INVALID_INPUT'
  | 'FILE_TOO_LARGE'
  | 'UNCERTAIN_OUTCOME';

export interface DriveServiceError {
  code: DriveErrorCode;
  message: string;
  statusCode?: number;
  reason?: string;
}

export type DriveOperationResult<T> =
  | {
      success: true;
      data: T;
    }
  | {
      success: false;
      error: DriveServiceError;
    };

export type DriveServiceStatus =
  | {
      status: 'ready';
      rootFolderId: string;
      source: 'environment' | 'local_file';
    }
  | {
      status: 'unavailable';
      reason: string;
    };

export interface UploadFileInput {
  content: Buffer;
  filename: string;
  mimeType: string;
  description?: string | null;
}

interface GoogleDriveApiResponseFile {
  id?: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  size?: string | number;
  webViewLink?: string;
  trashed?: boolean;
}

interface GoogleDriveListResponse {
  nextPageToken?: string;
  files?: GoogleDriveApiResponseFile[];
}

const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const MAX_PAGES_SAFETY_CAP = 50;
const PAGE_SIZE_BOUND = 100;

// Maximum allowed upload size (default: 25 MB)
export const MAX_UPLOAD_SIZE_BYTES = 25 * 1024 * 1024;

// Allowed MIME types for academic Resource Hub study materials
export const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', // .docx
  'application/msword', // .doc
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
  'application/vnd.ms-powerpoint', // .ppt
  'text/plain',
  'text/markdown',
  'application/zip',
  'image/jpeg',
  'image/png',
  'application/json',
]);

export class GoogleDriveService {
  private readonly client: OAuth2Client | null = null;
  private readonly rootFolderId: string | null = null;
  private readonly status: DriveServiceStatus;

  constructor(resolutionOrConfig: DriveCredentialResolution | Config) {
    let resolution: DriveCredentialResolution;

    if ('status' in resolutionOrConfig) {
      resolution = resolutionOrConfig;
    } else {
      resolution = resolveGoogleDriveCredentials(resolutionOrConfig);
    }

    if (resolution.status === 'ready' && resolution.rootFolderId) {
      this.client = resolution.client;
      this.rootFolderId = resolution.rootFolderId;
      this.status = {
        status: 'ready',
        rootFolderId: resolution.rootFolderId,
        source: resolution.source,
      };
    } else if (resolution.status === 'ready' && !resolution.rootFolderId) {
      this.status = {
        status: 'unavailable',
        reason: 'Google Drive root folder ID is not configured',
      };
    } else {
      this.status = {
        status: 'unavailable',
        reason: resolution.status === 'disabled' ? resolution.reason : 'Drive service is disabled',
      };
    }
  }

  /**
   * Returns current service readiness and configured root folder.
   */
  getStatus(): DriveServiceStatus {
    return this.status;
  }

  /**
   * Retrieves metadata for the configured root folder.
   */
  async getRootFolderMetadata(): Promise<DriveOperationResult<DriveFolderMetadata>> {
    if (!this.client || !this.rootFolderId) {
      return {
        success: false,
        error: {
          code: 'UNAVAILABLE',
          message:
            this.status.status === 'unavailable'
              ? this.status.reason
              : 'Google Drive client or root folder ID is not available',
        },
      };
    }

    const fields = 'id,name,mimeType,modifiedTime,webViewLink,trashed';
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      this.rootFolderId,
    )}?fields=${encodeURIComponent(fields)}`;

    try {
      const response = await this.client.request<GoogleDriveApiResponseFile>({
        url,
        method: 'GET',
      });

      if (!response.data || typeof response.data !== 'object') {
        return {
          success: false,
          error: {
            code: 'MALFORMED_RESPONSE',
            message: 'Drive API returned an invalid response body for root folder',
          },
        };
      }

      const data = response.data;
      if (!data.id || !data.name || !data.mimeType) {
        return {
          success: false,
          error: {
            code: 'MALFORMED_RESPONSE',
            message:
              'Root folder metadata is missing required identity fields (id, name, mimeType)',
          },
        };
      }

      if (data.trashed) {
        return {
          success: false,
          error: {
            code: 'NOT_FOUND',
            message: 'Configured Google Drive root folder has been trashed',
            statusCode: 404,
          },
        };
      }

      return {
        success: true,
        data: {
          id: data.id,
          name: data.name,
          mimeType: data.mimeType,
          modifiedTime: data.modifiedTime ?? null,
          webViewLink: data.webViewLink ?? null,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: this.sanitizeAndMapError(error, 'getRootFolderMetadata'),
      };
    }
  }

  /**
   * Lists non-trashed files and folders directly inside the configured root folder.
   * Handles pagination with nextPageToken up to MAX_PAGES_SAFETY_CAP.
   */
  async listRootFolderFiles(): Promise<DriveOperationResult<DriveFileMetadata[]>> {
    if (!this.client || !this.rootFolderId) {
      return {
        success: false,
        error: {
          code: 'UNAVAILABLE',
          message:
            this.status.status === 'unavailable'
              ? this.status.reason
              : 'Google Drive client or root folder ID is not available',
        },
      };
    }

    const allFiles: DriveFileMetadata[] = [];
    let pageToken: string | undefined = undefined;
    const seenPageTokens = new Set<string>();
    let pageCount = 0;

    // Strict query filter: inside root folder and not trashed
    const query = `'${this.rootFolderId.replace(/'/g, "\\'")}' in parents and trashed = false`;
    const fields = 'nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink,trashed)';

    do {
      pageCount++;
      if (pageCount > MAX_PAGES_SAFETY_CAP) {
        logger.warn('Google Drive file listing reached safety page cap; terminating pagination', {
          pageCount,
          filesRetrieved: allFiles.length,
        });
        break;
      }

      let url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
        query,
      )}&fields=${encodeURIComponent(fields)}&pageSize=${PAGE_SIZE_BOUND}`;

      if (pageToken) {
        url += `&pageToken=${encodeURIComponent(pageToken)}`;
      }

      try {
        const response = await this.client.request<GoogleDriveListResponse>({
          url,
          method: 'GET',
        });

        if (!response.data || typeof response.data !== 'object') {
          return {
            success: false,
            error: {
              code: 'MALFORMED_RESPONSE',
              message: 'Drive API returned an invalid response body during file listing',
            },
          };
        }

        const files = response.data.files ?? [];
        if (!Array.isArray(files)) {
          return {
            success: false,
            error: {
              code: 'MALFORMED_RESPONSE',
              message: 'Expected files array in Drive API response but received non-array',
            },
          };
        }

        for (const file of files) {
          if (!file || typeof file !== 'object' || !file.id || !file.name || !file.mimeType) {
            continue; // Skip malformed item safely
          }

          if (file.trashed) {
            continue;
          }

          let sizeBytes: number | null = null;
          if (file.size !== undefined && file.size !== null) {
            const parsedSize = Number(file.size);
            if (!Number.isNaN(parsedSize)) {
              sizeBytes = parsedSize;
            }
          }

          allFiles.push({
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            modifiedTime: file.modifiedTime ?? null,
            sizeBytes,
            webViewLink: file.webViewLink ?? null,
            isFolder: file.mimeType === FOLDER_MIME_TYPE,
          });
        }

        const nextToken: string | undefined = response.data.nextPageToken;
        if (!nextToken || typeof nextToken !== 'string') {
          break;
        }

        // Cycle detection: prevent infinite loop if Google Drive repeats nextPageToken
        if (seenPageTokens.has(nextToken)) {
          logger.warn(
            'Google Drive API returned a repeated nextPageToken; terminating pagination',
            {
              nextTokenPrefix: nextToken.slice(0, 10),
            },
          );
          break;
        }

        seenPageTokens.add(nextToken);
        pageToken = nextToken;
      } catch (error) {
        return {
          success: false,
          error: this.sanitizeAndMapError(error, 'listRootFolderFiles'),
        };
      }
    } while (pageToken);

    return {
      success: true,
      data: allFiles,
    };
  }

  /**
   * Uploads a file directly into the configured Resource Hub root folder using Drive v3 multipart upload.
   *
   * Security & Design Invariants:
   * 1. Validates filename (no path separators, non-empty, max 255 chars).
   * 2. Validates MIME type against educational allowlist.
   * 3. Enforces conservative MAX_UPLOAD_SIZE_BYTES (25 MB) and rejects empty content.
   * 4. Explicitly sets parent to configured root folder ID only.
   * 5. Never changes root folder or uploaded file permissions (no anyone/domain sharing).
   * 6. Validates API response; never blindly assumes success.
   * 7. Returns UNCERTAIN_OUTCOME on network timeouts/drops without blind retries.
   */
  async uploadFile(input: UploadFileInput): Promise<DriveOperationResult<DriveFileMetadata>> {
    if (!this.client || !this.rootFolderId) {
      return {
        success: false,
        error: {
          code: 'UNAVAILABLE',
          message:
            this.status.status === 'unavailable'
              ? this.status.reason
              : 'Google Drive client or root folder ID is not available',
        },
      };
    }

    // 1. Validate filename
    const trimmedFilename = input.filename ? input.filename.trim() : '';
    if (!trimmedFilename) {
      return {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Filename must not be empty',
        },
      };
    }

    if (
      trimmedFilename.includes('/') ||
      trimmedFilename.includes('\\') ||
      trimmedFilename.includes('..') ||
      path.basename(trimmedFilename) !== trimmedFilename
    ) {
      return {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Filename must not contain path components or path traversal sequences',
        },
      };
    }

    if (trimmedFilename.length > 255) {
      return {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Filename exceeds maximum allowed length of 255 characters',
        },
      };
    }

    // 2. Validate content
    if (!input.content || !Buffer.isBuffer(input.content) || input.content.length === 0) {
      return {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'File content must be a non-empty Buffer',
        },
      };
    }

    if (input.content.length > MAX_UPLOAD_SIZE_BYTES) {
      return {
        success: false,
        error: {
          code: 'FILE_TOO_LARGE',
          message: `File size (${input.content.length} bytes) exceeds maximum limit of ${MAX_UPLOAD_SIZE_BYTES} bytes (25 MB)`,
        },
      };
    }

    // 3. Validate MIME type
    const normalizedMimeType = input.mimeType ? input.mimeType.trim().toLowerCase() : '';
    if (!normalizedMimeType || !ALLOWED_MIME_TYPES.has(normalizedMimeType)) {
      return {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: `MIME type "${input.mimeType}" is not permitted for study resource uploads`,
        },
      };
    }

    // 4. Construct multipart body
    const boundary = `-------DriveHubBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--\r\n`;

    const metadata: Record<string, unknown> = {
      name: trimmedFilename,
      parents: [this.rootFolderId],
      mimeType: normalizedMimeType,
    };

    if (input.description && input.description.trim()) {
      metadata.description = input.description.trim();
    }

    const metadataPart =
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metadata);

    const mediaHeader = `Content-Type: ${normalizedMimeType}\r\n\r\n`;

    const multipartPayload = Buffer.concat([
      Buffer.from(delimiter),
      Buffer.from(metadataPart),
      Buffer.from(delimiter),
      Buffer.from(mediaHeader),
      input.content,
      Buffer.from(closeDelimiter),
    ]);

    const uploadUrl =
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,modifiedTime,size,webViewLink,trashed';

    try {
      const response = await this.client.request<GoogleDriveApiResponseFile>({
        url: uploadUrl,
        method: 'POST',
        headers: {
          'Content-Type': `multipart/related; boundary=${boundary}`,
          'Content-Length': String(multipartPayload.length),
        },
        data: multipartPayload,
      });

      if (
        !response.data ||
        typeof response.data !== 'object' ||
        typeof response.data.id !== 'string' ||
        !response.data.id
      ) {
        return {
          success: false,
          error: {
            code: 'MALFORMED_RESPONSE',
            message: 'Drive API returned an invalid response body for uploaded file',
          },
        };
      }

      const uploaded = response.data;
      const uploadedId: string = uploaded.id as string;
      let sizeBytes: number | null = null;
      if (uploaded.size !== undefined && uploaded.size !== null) {
        const parsed = Number(uploaded.size);
        if (!Number.isNaN(parsed)) {
          sizeBytes = parsed;
        }
      }

      return {
        success: true,
        data: {
          id: uploadedId,
          name: uploaded.name ?? trimmedFilename,
          mimeType: uploaded.mimeType ?? normalizedMimeType,
          modifiedTime: uploaded.modifiedTime ?? null,
          sizeBytes: sizeBytes ?? input.content.length,
          webViewLink: uploaded.webViewLink ?? null,
          isFolder: false,
        },
      };
    } catch (error) {
      // Check for network timeout or uncertain outcome
      if (error && typeof error === 'object') {
        const errObj = error as { code?: string; message?: string };
        if (
          errObj.code === 'ECONNRESET' ||
          errObj.code === 'ETIMEDOUT' ||
          errObj.code === 'ESOCKETTIMEDOUT' ||
          /timeout|connection reset|socket hang up/i.test(errObj.message ?? '')
        ) {
          logger.warn(
            'Google Drive upload encountered a network interruption after transmission; outcome is uncertain',
            {
              filename: trimmedFilename,
              error: errObj.message,
            },
          );
          return {
            success: false,
            error: {
              code: 'UNCERTAIN_OUTCOME',
              message:
                'Upload connection was interrupted or timed out. The file may or may not have been received by Google Drive. Do not retry blindly.',
            },
          };
        }
      }

      return {
        success: false,
        error: this.sanitizeAndMapError(error, 'uploadFile'),
      };
    }
  }

  /**
   * Sanitizes and maps caught Google API errors to typed DriveServiceError.
   * Strips out tokens, secrets, or sensitive request configuration.
   */
  private sanitizeAndMapError(error: unknown, operation: string): DriveServiceError {
    let statusCode: number | undefined = undefined;
    let rawMessage = 'Unknown Google Drive API error';

    let reason: string | undefined = undefined;

    if (error && typeof error === 'object') {
      const errObj = error as {
        status?: number;
        code?: number | string;
        response?: {
          status?: number;
          data?: {
            error?: {
              message?: string;
              errors?: Array<{ reason?: string; message?: string }>;
            };
          };
        };
        message?: string;
      };

      statusCode =
        errObj.response?.status ?? (typeof errObj.status === 'number' ? errObj.status : undefined);
      if (!statusCode && typeof errObj.code === 'number') {
        statusCode = errObj.code;
      }

      if (errObj.response?.data?.error?.errors?.[0]?.reason) {
        reason = errObj.response.data.error.errors[0].reason;
      }

      if (errObj.response?.data?.error?.message) {
        rawMessage = errObj.response.data.error.message;
      } else if (errObj.message) {
        rawMessage = errObj.message;
      }
    } else if (typeof error === 'string') {
      rawMessage = error;
    }

    // Sanitize any bearer tokens, authorization headers, or secrets in rawMessage
    const sanitizedMessage = rawMessage
      .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
      .replace(/key=[A-Za-z0-9\-._~+/]+/gi, 'key=[REDACTED]');

    let code: DriveErrorCode = 'API_ERROR';
    if (statusCode === 401) {
      code = 'AUTH_ERROR';
    } else if (statusCode === 403) {
      // Distinguish storage quota exceeded and user rate limits from ordinary permission denials
      const isQuotaReason =
        reason === 'storageQuotaExceeded' ||
        reason === 'quotaExceeded' ||
        /storage quota|quota exceeded/i.test(sanitizedMessage);
      const isRateLimitReason =
        reason === 'userRateLimitExceeded' ||
        reason === 'rateLimitExceeded' ||
        /user rate limit exceeded|rate limit/i.test(sanitizedMessage);

      if (isQuotaReason) {
        code = 'QUOTA_EXCEEDED';
      } else if (isRateLimitReason) {
        code = 'RATE_LIMITED';
      } else {
        code = 'PERMISSION_DENIED';
      }
    } else if (statusCode === 404) {
      code = 'NOT_FOUND';
    } else if (statusCode === 429) {
      code = 'RATE_LIMITED';
    }

    logger.warn(`Google Drive API operation "${operation}" failed`, {
      code,
      statusCode,
      reason,
      message: sanitizedMessage,
    });

    return {
      code,
      message: sanitizedMessage,
      statusCode,
      reason,
    };
  }
}
