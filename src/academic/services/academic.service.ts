import crypto from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { SubjectRepository } from '../repositories/subject.repository.js';
import { ResourceRepository } from '../repositories/resource.repository.js';
import { ResourceSubmissionRepository } from '../repositories/resource-submission.repository.js';
import {
  GoogleDriveService,
  ALLOWED_MIME_TYPES,
  MAX_UPLOAD_SIZE_BYTES,
} from './google-drive.service.js';
import { logger } from '../../shared/logger.js';
import {
  createResourceSchema,
  CreateResourceInput,
  submitFileResourceSchema,
  SubmitFileResourceInput,
  SubmissionResult,
  PaginatedResult,
  Resource,
  ResourceWithSubject,
  SearchResourcesFilter,
  StagedSubmission,
  Subject,
  RESOURCE_CATEGORIES,
  OFFICIAL_SUBJECTS,
  getOfficialSubjectName,
  normalizeResourceUrl,
  serializeDashboardCustomId,
} from '../types.js';

// The canonical Semester 1 subjects defined by product decisions
export const SEMESTER_1_INITIAL_SUBJECTS = [
  { code: 'BDA', name: OFFICIAL_SUBJECTS.BDA, semester: 1 },
  { code: 'LANA', name: OFFICIAL_SUBJECTS.LANA, semester: 1 },
  { code: 'ATA', name: OFFICIAL_SUBJECTS.ATA, semester: 1 },
  { code: 'FSP', name: OFFICIAL_SUBJECTS.FSP, semester: 1 },
] as const;

export class AcademicService {
  constructor(
    private readonly subjectRepo: SubjectRepository = new SubjectRepository(),
    private readonly resourceRepo: ResourceRepository = new ResourceRepository(),
    private readonly driveService?: GoogleDriveService,
    private readonly submissionRepo?: ResourceSubmissionRepository,
  ) {}

  /**
   * Seeds the 4 canonical Semester 1 subjects for a guild idempotently.
   */
  async seedInitialSubjects(guildId: string): Promise<{ created: string[]; existing: string[] }> {
    const created: string[] = [];
    const existing: string[] = [];

    for (const sub of SEMESTER_1_INITIAL_SUBJECTS) {
      const res = await this.subjectRepo.upsertSeedSubject({
        guildId,
        semester: sub.semester,
        code: sub.code,
        name: sub.name,
      });

      if (res.created) {
        created.push(sub.code);
      } else {
        existing.push(sub.code);
      }
    }

    return { created, existing };
  }

  /**
   * Retrieves active subjects for student browsing.
   */
  async listSubjects(guildId: string, semester?: number): Promise<Subject[]> {
    return this.subjectRepo.getActiveSubjects(guildId, semester);
  }

  /**
   * Resolves a subject by its code or UUID.
   */
  async getSubjectByCodeOrId(guildId: string, codeOrId: string): Promise<Subject | null> {
    return this.subjectRepo.getSubjectByCodeOrId(guildId, codeOrId);
  }

  /**
   * Adds a new resource with input validation, subject resolution, URL normalization,
   * duplicate check, and submitter role enforcement.
   *
   * Security Invariant:
   * - If submitterRole is 'student', reviewStatus is unconditionally 'pending' and isPublished is false.
   * - Only when isStaffVerified is true can submitterRole be 'staff', reviewStatus 'approved', and isPublished true.
   */
  async addResource(input: CreateResourceInput): Promise<Resource> {
    const validated = createResourceSchema.parse(input);
    const normalizedUrl = normalizeResourceUrl(validated.url);

    const subject = await this.subjectRepo.getSubjectByCodeOrId(
      validated.guildId,
      validated.subjectCodeOrId,
    );
    if (!subject) {
      throw new Error(
        `Subject "${validated.subjectCodeOrId}" not found in this server. Please pick an active subject (e.g. BDA, LANA, ATA, FSP).`,
      );
    }

    // Application-level duplicate check (within same guild and subject)
    const existing = await this.resourceRepo.getActiveResourceBySubjectAndUrl(
      validated.guildId,
      subject.id,
      normalizedUrl,
    );
    if (existing) {
      throw new Error(
        `A resource with this URL already exists under ${subject.code} (${subject.name}): "${existing.title}".`,
      );
    }

    // Determine authorization and submission status
    // Only positively verified staff can publish directly; all unverified or student submissions enter pending review.
    const isStaff = input.isStaffVerified === true;
    const submitterRole = isStaff ? 'staff' : 'student';
    const reviewStatus = isStaff ? 'approved' : 'pending';
    const isPublished = isStaff;

    return this.resourceRepo.createResource({
      guildId: validated.guildId,
      subjectId: subject.id,
      title: validated.title,
      description: validated.description,
      url: normalizedUrl,
      category: validated.category,
      contributorId: validated.contributorId,
      submitterRole,
      reviewStatus,
      isPublished,
      isActive: true,
      driveFileId: input.driveFileId ?? null,
      categories: input.categories,
    });
  }

  /**
   * Orchestrates the Phase 4A resource submission lifecycle with Google Drive upload.
   *
   * Lifecycle Invariants:
   * 1. Pre-validates subject existence before any upload attempt.
   * 2. Uploads file to Google Drive using injected or configured GoogleDriveService.
   * 3. Handles definite upload failures (FILE_TOO_LARGE, INVALID_INPUT, AUTH_ERROR, etc.) -> returns upload_failed.
   * 4. Handles uncertain upload outcomes (ETIMEDOUT, socket drops) -> returns pending_verification;
   *    NEVER retries blindly or creates false successful resource records.
   * 5. Confirmed Drive upload creates resource record with driveFileId, webViewLink, and appropriate review status:
   *    - Student submissions (isStaffVerified === false) -> pending_review, isPublished = false.
   *    - Staff submissions (isStaffVerified === true) -> approved, isPublished = true.
   */
  async submitFileResource(input: SubmitFileResourceInput): Promise<SubmissionResult> {
    const validated = submitFileResourceSchema.parse(input);

    // Validate filename (no path traversal, non-empty, max 255 chars)
    const trimmedFilename = (validated.filename ?? '').trim();
    if (
      !trimmedFilename ||
      trimmedFilename.includes('/') ||
      trimmedFilename.includes('\\') ||
      trimmedFilename.includes('..')
    ) {
      return {
        status: 'upload_failed',
        submissionId: '',
        message: 'Invalid filename: path traversal sequences and separators are not permitted.',
        errorCode: 'INVALID_FILENAME',
      };
    }

    // Validate MIME type
    const normalizedMimeType = (validated.mimeType ?? '').trim().toLowerCase();
    if (!normalizedMimeType || !ALLOWED_MIME_TYPES.has(normalizedMimeType)) {
      return {
        status: 'upload_failed',
        submissionId: '',
        message: `MIME type "${validated.mimeType}" is not permitted for study resource uploads.`,
        errorCode: 'INVALID_MIME_TYPE',
      };
    }

    // Validate file buffer
    if (!input.fileBuffer || !Buffer.isBuffer(input.fileBuffer) || input.fileBuffer.length === 0) {
      return {
        status: 'upload_failed',
        submissionId: '',
        message: 'File content must be a non-empty Buffer.',
        errorCode: 'EMPTY_FILE',
      };
    }

    if (input.fileBuffer.length > MAX_UPLOAD_SIZE_BYTES) {
      return {
        status: 'upload_failed',
        submissionId: '',
        message: `File size (${input.fileBuffer.length} bytes) exceeds maximum permitted limit of 25 MB.`,
        errorCode: 'FILE_TOO_LARGE',
      };
    }

    // 1. Resolve subject first (fail-fast before any Drive API operation)
    const subject = await this.subjectRepo.getSubjectByCodeOrId(
      validated.guildId,
      validated.subjectCodeOrId,
    );
    if (!subject) {
      throw new Error(
        `Subject "${validated.subjectCodeOrId}" not found in this server. Please pick an active subject (e.g. BDA, LANA, ATA, FSP).`,
      );
    }

    // 2. Compute application content SHA-256 hash and assign stable submission ID
    const contentSha256 = crypto.createHash('sha256').update(input.fileBuffer).digest('hex');
    const submissionId = crypto.randomUUID();
    const idempotencyKey =
      validated.idempotencyKey ??
      `${validated.guildId}:${validated.contributorId}:${contentSha256}`;

    const isStaff = input.isStaffVerified === true;
    const submitterRole = isStaff ? 'staff' : 'student';
    const reviewStatus = isStaff ? 'approved' : 'pending';
    const isPublished = isStaff;
    const STALE_LEASE_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes

    let activeSubmissionId: string = submissionId;
    let reusableVerifiedDriveFile: import('./google-drive.service.js').DriveFileMetadata | null = null;
    let targetParentFolderId: string | undefined = undefined;

    // Resolve Drive service
    const driveService = this.driveService;

    // Resolve target destination folder if Drive is available
    if (
      driveService &&
      driveService.getStatus().status === 'ready' &&
      typeof driveService.resolveOrCreateSubjectFolder === 'function'
    ) {
      const folderRes = await driveService.resolveOrCreateSubjectFolder(subject.code);
      if (folderRes.success && folderRes.data.id) {
        targetParentFolderId = folderRes.data.id;
      } else if (typeof driveService.getRootFolderId === 'function') {
        targetParentFolderId = driveService.getRootFolderId() ?? undefined;
      }
    }

    // 3. Staging persistence before upload (if submissionRepo is injected)
    if (this.submissionRepo) {
      try {
        const intentResult = await this.submissionRepo.createSubmissionIntent({
          id: submissionId,
          idempotencyKey,
          guildId: validated.guildId,
          contributorId: validated.contributorId,
          subjectId: subject.id,
          title: validated.title,
          description: validated.description,
          category: validated.category,
          categories: validated.categories,
          filename: validated.filename,
          mimeType: validated.mimeType,
          fileSizeBytes: input.fileBuffer.length,
          contentSha256,
          isStaffVerified: isStaff,
        });

        activeSubmissionId = intentResult.submission.id;

        // If duplicate submission exists in a terminal or in-flight state, prevent duplicate upload
        if (!intentResult.created) {
          const existing = intentResult.submission;

          // Detect idempotency key payload mismatch (different content, subject, or contributor)
          if (
            existing.contentSha256 !== contentSha256 ||
            existing.subjectId !== subject.id ||
            existing.contributorId !== validated.contributorId
          ) {
            return {
              status: 'upload_failed',
              submissionId: existing.id,
              message:
                'Idempotency key conflict: an existing submission exists with this idempotency key but with different content or parameters.',
              errorCode: 'IDEMPOTENCY_CONFLICT',
            };
          }

          // In-flight upload check with stale lease recovery
          if (existing.status === 'uploading') {
            const updatedAtTime = existing.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
            const isStale = Date.now() - updatedAtTime > STALE_LEASE_THRESHOLD_MS;

            if (!isStale) {
              return {
                status: 'upload_failed',
                submissionId: existing.id,
                message: 'An upload for this file is already in progress. Please wait a moment.',
                errorCode: 'CONCURRENT_UPLOAD',
              };
            }

            logger.warn('Reclaiming stale/abandoned upload lease for submission', {
              submissionId: existing.id,
              lastUpdated: existing.updatedAt,
            });
            // Eligible for stale lease reclamation in claimForUpload
          }

          // If already published or reviewed, return existing resource
          if (existing.status === 'approved' || existing.status === 'pending_review') {
            if (existing.resourceId) {
              const res = await this.resourceRepo.getResourceById(
                validated.guildId,
                existing.resourceId,
                { requireApproved: false },
              );
              if (res) {
                return {
                  status: existing.status,
                  submissionId: existing.id,
                  resource: res,
                  driveFileId: existing.driveFileId ?? '',
                  message: `Submission already processed (${existing.status}).`,
                };
              }
            }
          }

          // If existing submission already has a driveFileId, verify before re-uploading (idempotent reuse)
          if (
            existing.driveFileId &&
            driveService &&
            driveService.getStatus().status === 'ready' &&
            typeof driveService.verifyUploadedFile === 'function'
          ) {
            const verifyExisting = await driveService.verifyUploadedFile({
              fileId: existing.driveFileId,
              expectedName: validated.filename,
              expectedParentFolderId: targetParentFolderId,
            });

            if (verifyExisting.success && verifyExisting.data?.verified && verifyExisting.data.file) {
              reusableVerifiedDriveFile = verifyExisting.data.file;
              logger.info('Reusing existing verified Google Drive file for idempotent submission', {
                submissionId: existing.id,
                driveFileId: existing.driveFileId,
              });
            }
          }

          if (existing.status === 'upload_failed' || existing.status === 'pending_verification') {
            if (reusableVerifiedDriveFile) {
              // Atomically reset the submission back to 'pending_upload' so it can be claimed and finalized
              const reset = await this.submissionRepo.resetFailedSubmissionForRetry(
                validated.guildId,
                existing.id,
              );
              if (!reset) {
                return {
                  status: 'upload_failed',
                  submissionId: existing.id,
                  message:
                    'Could not claim submission for retry. Another process or upload is already handling this submission.',
                  errorCode: 'CONCURRENT_UPLOAD',
                };
              }
            } else if (existing.status === 'pending_verification') {
              return {
                status: 'pending_verification',
                submissionId: existing.id,
                message:
                  'A previous upload attempt for this file is pending verification. Please await manual reconciliation before retrying.',
                error: existing.failureReason ?? 'Uncertain outcome awaiting reconciliation',
                filename: existing.filename,
              };
            } else if (existing.status === 'upload_failed') {
              // Safety invariant: if a Drive file was created before failure, do not retry blindly
              if (existing.driveFileId) {
                const updated = await this.submissionRepo.updateStatus({
                  guildId: validated.guildId,
                  submissionId: existing.id,
                  fromStatus: 'upload_failed',
                  toStatus: 'pending_verification',
                  failureReason:
                    existing.failureReason ?? 'Drive file created without catalog linkage',
                });

                if (!updated) {
                  // Concurrent status change occurred; re-read latest state
                  const latest = await this.submissionRepo.getById(
                    validated.guildId,
                    existing.id,
                  );
                  if (latest) {
                    if (latest.status === 'pending_verification') {
                      return {
                        status: 'pending_verification',
                        submissionId: latest.id,
                        message:
                          'A previous upload attempt for this file is pending verification. Please await manual reconciliation before retrying.',
                        error: latest.failureReason ?? 'Uncertain outcome awaiting reconciliation',
                        filename: latest.filename,
                      };
                    }
                    if (latest.status === 'approved' || latest.status === 'pending_review') {
                      if (latest.resourceId) {
                        const res = await this.resourceRepo.getResourceById(
                          validated.guildId,
                          latest.resourceId,
                          { requireApproved: false },
                        );
                        if (res) {
                          return {
                            status: latest.status,
                            submissionId: latest.id,
                            resource: res,
                            driveFileId: latest.driveFileId ?? '',
                            message: `Submission already processed (${latest.status}).`,
                          };
                        }
                      }
                    }
                    if (latest.status === 'uploading') {
                      return {
                        status: 'upload_failed',
                        submissionId: latest.id,
                        message:
                          'An upload for this file is already in progress. Please wait a moment.',
                        errorCode: 'CONCURRENT_UPLOAD',
                      };
                    }
                  }

                  return {
                    status: 'upload_failed',
                    submissionId: existing.id,
                    message:
                      'Could not stage failed submission for verification. The submission state changed concurrently.',
                    errorCode: 'CONCURRENT_UPLOAD',
                  };
                }

                return {
                  status: 'pending_verification',
                  submissionId: updated.id,
                  message:
                    'A previous upload attempt created a Drive file but failed to complete. Staged for staff reconciliation; do not retry blindly.',
                  error: updated.failureReason ?? 'Drive file created without catalog linkage',
                  filename: updated.filename,
                };
              }

              // Atomically reset the failed submission back to 'pending_upload'
              const reset = await this.submissionRepo.resetFailedSubmissionForRetry(
                validated.guildId,
                existing.id,
              );
              if (!reset) {
                return {
                  status: 'upload_failed',
                  submissionId: existing.id,
                  message:
                    'Could not claim submission for retry. Another process or upload is already handling this submission.',
                  errorCode: 'CONCURRENT_UPLOAD',
                };
              }
            }
          }
        }

        // Atomically claim the submission for upload ('pending_upload' -> 'uploading' or reclaim stale 'uploading')
        const claimed = await this.submissionRepo.claimForUpload(
          validated.guildId,
          activeSubmissionId,
          300,
        );
        if (!claimed) {
          if (!intentResult.created) {
            return {
              status: 'upload_failed',
              submissionId: activeSubmissionId,
              message:
                'Could not claim submission for upload. It may already be in progress or in an unclaimable state.',
              errorCode: 'CONCURRENT_UPLOAD',
            };
          }
          return {
            status: 'upload_failed',
            submissionId: activeSubmissionId,
            message: 'Failed to claim newly staged submission for upload.',
            errorCode: 'CLAIM_FAILED',
          };
        }
      } catch (err: unknown) {
        const errorObj = err as { code?: string; message?: string };
        const isTableMissing =
          errorObj?.code === '42P01' ||
          (typeof errorObj?.message === 'string' &&
            /relation .*resource_submissions.* does not exist/i.test(errorObj.message));

        if (isTableMissing) {
          // If staging table doesn't exist (unapplied migration 011), fail safely with typed error
          return {
            status: 'upload_failed',
            submissionId,
            message:
              'Durable submission staging is unavailable: required database table is missing.',
            errorCode: 'STAGING_UNAVAILABLE',
          };
        }

        // True database/network error should not masquerade as missing migration
        return {
          status: 'upload_failed',
          submissionId,
          message: `Database error during submission staging: ${errorObj?.message ?? 'unknown database error'}`,
          errorCode: 'DATABASE_ERROR',
        };
      }
    }

    // 4. Resolve Drive service
    if (!driveService) {
      if (this.submissionRepo) {
        await this.submissionRepo
          .updateStatus({
            guildId: validated.guildId,
            submissionId: activeSubmissionId,
            fromStatus: 'uploading',
            toStatus: 'upload_failed',
            failureReason: 'Google Drive integration is not available or unconfigured',
          })
          .catch(() => {});
      }
      return {
        status: 'upload_failed',
        submissionId: activeSubmissionId,
        message: 'Google Drive integration is not available or unconfigured on this bot.',
        errorCode: 'UNAVAILABLE',
      };
    }

    const driveStatus = driveService.getStatus();
    if (driveStatus.status !== 'ready') {
      if (this.submissionRepo) {
        await this.submissionRepo
          .updateStatus({
            guildId: validated.guildId,
            submissionId: activeSubmissionId,
            fromStatus: 'uploading',
            toStatus: 'upload_failed',
            failureReason: `Google Drive is unavailable: ${driveStatus.reason}`,
          })
          .catch(() => {});
      }
      return {
        status: 'upload_failed',
        submissionId: activeSubmissionId,
        message: `Google Drive is unavailable: ${driveStatus.reason}`,
        errorCode: 'UNAVAILABLE',
      };
    }

    let uploadedFile: import('./google-drive.service.js').DriveFileMetadata;

    // 5. If we have a verified reusable Drive file from a retried submission, skip upload
    if (reusableVerifiedDriveFile) {
      uploadedFile = reusableVerifiedDriveFile;
    } else {
      // 6. Perform Drive upload (State: uploading)
      const uploadResult = await driveService.uploadFile({
        content: input.fileBuffer,
        filename: validated.filename,
        mimeType: validated.mimeType,
        description: validated.description ?? undefined,
        parentFolderId: targetParentFolderId,
        subjectCode: subject.code,
      });

      // Handle Uncertain Outcome (Network timeouts, socket resets after transmission)
      if (!uploadResult.success && uploadResult.error.code === 'UNCERTAIN_OUTCOME') {
        if (this.submissionRepo) {
          await this.submissionRepo
            .updateStatus({
              guildId: validated.guildId,
              submissionId: activeSubmissionId,
              fromStatus: 'uploading',
              toStatus: 'pending_verification',
              failureReason: uploadResult.error.message,
            })
            .catch(() => {});
        }
        return {
          status: 'pending_verification',
          submissionId: activeSubmissionId,
          message:
            'Upload connection timed out or was interrupted. The file may or may not have been saved in Google Drive. Submission has entered pending verification for reconciliation.',
          error: uploadResult.error.message,
          filename: validated.filename,
        };
      }

      // Handle Definite Failure (State: upload_failed)
      if (!uploadResult.success) {
        if (this.submissionRepo) {
          await this.submissionRepo
            .updateStatus({
              guildId: validated.guildId,
              submissionId: activeSubmissionId,
              fromStatus: 'uploading',
              toStatus: 'upload_failed',
              failureReason: uploadResult.error.message,
            })
            .catch(() => {});
        }
        return {
          status: 'upload_failed',
          submissionId: activeSubmissionId,
          message: uploadResult.error.message,
          errorCode: uploadResult.error.code,
          statusCode: uploadResult.error.statusCode,
          reason: uploadResult.error.reason,
        };
      }

      uploadedFile = uploadResult.data;
    }

    // 7. MANDATORY POST-UPLOAD VERIFICATION BEFORE PERSISTING SUCCESS
    // Confirm the file actually exists in Google Drive, has matching name, and is in target folder
    const expectedParent =
      targetParentFolderId ||
      (typeof driveService.getRootFolderId === 'function' ? driveService.getRootFolderId() : '') ||
      '';

    let verifiedFile = uploadedFile;

    if (!reusableVerifiedDriveFile && typeof driveService.verifyUploadedFile === 'function') {
      const verifyResult = await driveService.verifyUploadedFile({
        fileId: uploadedFile.id,
        expectedName: validated.filename,
        expectedParentFolderId: expectedParent,
      });

      if (!verifyResult.success || !verifyResult.data?.verified) {
        const verifyReason =
          !verifyResult.success
            ? `Post-upload verification request failed: ${verifyResult.error.message}`
            : `Post-upload verification failed: ${verifyResult.data?.reason ?? 'file not verified in destination folder'}`;

        logger.warn('Google Drive post-upload verification failed', {
          submissionId: activeSubmissionId,
          driveFileId: uploadedFile.id,
          expectedFolder: expectedParent,
          reason: verifyReason,
        });

        if (this.submissionRepo) {
          await this.submissionRepo
            .updateStatus({
              guildId: validated.guildId,
              submissionId: activeSubmissionId,
              fromStatus: 'uploading',
              toStatus: 'pending_verification',
              driveFileId: uploadedFile.id,
              failureReason: verifyReason,
            })
            .catch(() => {});
        }

        return {
          status: 'pending_verification',
          submissionId: activeSubmissionId,
          driveFileId: uploadedFile.id,
          filename: validated.filename,
          message: `File upload succeeded but verification in destination folder failed. Staged for staff recovery: ${verifyReason}`,
          error: verifyReason,
        };
      }

      verifiedFile = verifyResult.data.file ?? uploadedFile;
    }

    // 8. Upload Verified - Record confirmed Drive file ID in staging BEFORE resource insertion!
    const driveUrl =
      verifiedFile.webViewLink ?? `https://drive.google.com/file/d/${verifiedFile.id}/view`;

    if (this.submissionRepo) {
      await this.submissionRepo
        .recordConfirmedUpload({
          guildId: validated.guildId,
          submissionId: activeSubmissionId,
          driveFileId: verifiedFile.id,
          nextStatus: isStaff ? 'approved' : 'pending_review',
        })
        .catch(() => {});
    }

    // 9. Create database record with Drive file metadata
    let resource: Resource;
    try {
      resource = await this.resourceRepo.createResource({
        guildId: validated.guildId,
        subjectId: subject.id,
        title: validated.title,
        description: validated.description,
        url: driveUrl,
        category: validated.category,
        contributorId: validated.contributorId,
        submitterRole,
        reviewStatus,
        isPublished,
        isActive: true,
        driveFileId: verifiedFile.id,
        categories: validated.categories,
      });
    } catch (err: unknown) {
      if (!this.submissionRepo) {
        throw err;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      return {
        status: 'upload_failed',
        submissionId: activeSubmissionId,
        message: `File was uploaded and verified in Drive (${verifiedFile.id}), but resource catalog record creation failed: ${errorMsg}. Staged for recovery.`,
        errorCode: 'RESOURCE_CREATION_FAILED',
      };
    }

    // 10. Link resource ID back to staging submission
    if (this.submissionRepo) {
      await this.submissionRepo
        .linkResourceId(validated.guildId, activeSubmissionId, resource.id)
        .catch(() => {});
    }

    if (isStaff) {
      return {
        status: 'approved',
        submissionId: activeSubmissionId,
        resource,
        driveFileId: verifiedFile.id,
        message: `Resource "${resource.title}" uploaded, verified in Google Drive, and published successfully.`,
      };
    }

    return {
      status: 'pending_review',
      submissionId: activeSubmissionId,
      resource,
      driveFileId: verifiedFile.id,
      message: `Resource "${resource.title}" uploaded, verified in Google Drive, and queued for staff moderation.`,
    };
  }

  /**
   * Approves a pending student submission.
   * Rejects self-approval (reviewerId === contributorId).
   */
  async approveSubmission(
    guildId: string,
    resourceId: string,
    reviewerId: string,
    isStaffVerified: boolean = false,
  ): Promise<ResourceWithSubject> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can approve resource submissions.');
    }

    // Fetch resource across guild regardless of reviewStatus to inspect submitter
    const resource = await this.resourceRepo.getResourceById(guildId, resourceId, {
      requireApproved: false,
    });

    if (!resource) {
      throw new Error(`Pending resource "${resourceId}" not found in this server.`);
    }

    if (resource.reviewStatus !== 'pending') {
      throw new Error(
        `Cannot approve resource "${resource.title}": it is currently in status "${resource.reviewStatus}".`,
      );
    }

    // Self-approval prohibition
    if (resource.contributorId === reviewerId) {
      throw new Error('Staff members cannot approve their own resource submissions.');
    }

    const updated = await this.resourceRepo.updateReviewStatus({
      guildId,
      resourceId,
      status: 'approved',
      reviewerId,
    });

    if (!updated) {
      throw new Error('Failed to approve resource: submission may have already been reviewed.');
    }

    return updated;
  }

  /**
   * Rejects a pending student submission with a mandatory reason.
   */
  async rejectSubmission(
    guildId: string,
    resourceId: string,
    reviewerId: string,
    rejectionReason: string,
    isStaffVerified: boolean = false,
  ): Promise<ResourceWithSubject> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can reject resource submissions.');
    }

    const trimmedReason = rejectionReason.trim();
    if (!trimmedReason) {
      throw new Error('A rejection reason must be provided when rejecting a submission.');
    }

    const resource = await this.resourceRepo.getResourceById(guildId, resourceId, {
      requireApproved: false,
    });

    if (!resource) {
      throw new Error(`Pending resource "${resourceId}" not found in this server.`);
    }

    if (resource.reviewStatus !== 'pending') {
      throw new Error(
        `Cannot reject resource "${resource.title}": it is currently in status "${resource.reviewStatus}".`,
      );
    }

    const updated = await this.resourceRepo.updateReviewStatus({
      guildId,
      resourceId,
      status: 'rejected',
      reviewerId,
      rejectionReason: trimmedReason,
    });

    if (!updated) {
      throw new Error('Failed to reject resource: submission may have already been reviewed.');
    }

    return updated;
  }

  /**
   * Lists pending submissions for staff review queue.
   */
  async listPendingSubmissions(
    guildId: string,
    isStaffVerified: boolean = false,
    limit: number = 20,
    offset: number = 0,
  ): Promise<ResourceWithSubject[]> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can view the pending review queue.');
    }
    const safeLimit = Math.max(1, Math.min(50, limit));
    const safeOffset = Math.max(0, offset);
    return this.resourceRepo.getPendingResources(guildId, safeLimit, safeOffset);
  }

  /**
   * Counts the total number of pending submissions in the moderation queue.
   */
  async countPendingSubmissions(
    guildId: string,
    isStaffVerified: boolean = false,
  ): Promise<number> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can count the pending review queue.');
    }
    return this.resourceRepo.countPendingResources(guildId);
  }

  /**
   * Lists staged submissions eligible for recovery (uncertain Drive outcome or orphaned uploads).
   * Staff verification required; strictly guild-scoped; bounded pagination limit.
   */
  async listSubmissionsForRecovery(
    guildId: string,
    isStaffVerified: boolean = false,
    limit: number = 20,
  ): Promise<StagedSubmission[]> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can view the submission recovery queue.');
    }
    if (!this.submissionRepo) {
      return [];
    }
    const safeLimit = Math.max(1, Math.min(50, limit));
    return this.submissionRepo.listSubmissionsForRecovery(guildId, safeLimit);
  }

  /**
   * Retrieves a staged submission by ID for staff inspection.
   * Staff verification required; strictly guild-scoped.
   */
  async getSubmissionById(
    guildId: string,
    submissionId: string,
    isStaffVerified: boolean = false,
  ): Promise<StagedSubmission | null> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can inspect staged submission records.');
    }
    if (!this.submissionRepo) {
      return null;
    }
    return this.submissionRepo.getById(guildId, submissionId);
  }

  /**
   * Attaches an additional category to an existing resource.
   */
  async addResourceCategory(
    guildId: string,
    resourceId: string,
    category: string,
    isStaffVerified: boolean = false,
  ): Promise<void> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can modify resource categories.');
    }
    const resource = await this.resourceRepo.getResourceById(guildId, resourceId, {
      requireApproved: false,
    });
    if (!resource) {
      throw new Error(`Resource "${resourceId}" not found in this server.`);
    }
    await this.resourceRepo.attachCategory(guildId, resourceId, category);
  }

  /**
   * Removes an additional category from an existing resource.
   */
  async removeResourceCategory(
    guildId: string,
    resourceId: string,
    category: string,
    isStaffVerified: boolean = false,
  ): Promise<boolean> {
    if (!isStaffVerified) {
      throw new Error('Only authorized staff can modify resource categories.');
    }
    return this.resourceRepo.removeCategory(guildId, resourceId, category);
  }

  /**
   * Lists all categories attached to a resource.
   */
  async getResourceCategories(guildId: string, resourceId: string): Promise<string[]> {
    return this.resourceRepo.getResourceCategories(guildId, resourceId);
  }

  /**
   * Deactivates a resource, preserving auditability.
   */
  async deactivateResource(guildId: string, resourceId: string): Promise<Resource> {
    const resource = await this.resourceRepo.deactivateResource(guildId, resourceId);
    if (!resource) {
      throw new Error(`Active resource with ID "${resourceId}" not found in this server.`);
    }
    return resource;
  }

  /**
   * Searches and filters active, approved resources for students.
   */
  async searchResources(
    filter: SearchResourcesFilter,
  ): Promise<PaginatedResult<ResourceWithSubject>> {
    return this.resourceRepo.searchResources(filter);
  }

  /**
   * Retrieves staged submissions for a specific student contributor.
   * Scoped strictly by guildId and contributorId for security and privacy.
   */
  async listUserSubmissions(
    guildId: string,
    contributorId: string,
    limit: number = 10,
    offset: number = 0,
  ): Promise<{ items: StagedSubmission[]; total: number }> {
    if (!this.submissionRepo) {
      return { items: [], total: 0 };
    }
    const safeLimit = Math.max(1, Math.min(25, limit));
    const safeOffset = Math.max(0, offset);
    return this.submissionRepo.listSubmissionsByContributor(guildId, contributorId, safeLimit, safeOffset);
  }

  /**
   * Retrieves published resource counts grouped by subject code for a guild.
   */
  async getSubjectResourceCounts(guildId: string): Promise<Record<string, number>> {
    return this.resourceRepo.getSubjectResourceCounts(guildId);
  }

  /**
   * Retrieves published resource counts grouped by category for a specific subject within a guild.
   */
  async getSubjectCategoryResourceCounts(
    guildId: string,
    subjectId: string,
  ): Promise<Record<string, number>> {
    return this.resourceRepo.getSubjectCategoryResourceCounts(guildId, subjectId);
  }


  /**
   * Renders the permanent, channel-pinned Resource Hub Home Panel or a user's private home view.
   * Row 1: Subject buttons (BDA, LANA, ATA, FSP)
   * Row 2: Browse All, Search, Contribute, and My Submissions
   */
  renderPermanentHomePanel(
    subjectCounts?: Record<string, number>,
    userId?: string,
  ): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 BS IIT Jodhpur — Academic Resource Hub')
      .setDescription(
        'Welcome to the official study materials hub for **Semester 1** (BS in Data Science & Applications).\n\n' +
          'Access lecture slides, textbook notes, practice sets, past quizzes, and reference videos curated for your courses.\n\n' +
          '📌 **Quick Actions:** Click any subject below, browse all resources, search by keyword, or view your submissions.',
      )
      .setColor(0x5865f2)
      .addFields(
        {
          name: '📊 BDA',
          value: `${OFFICIAL_SUBJECTS.BDA}${subjectCounts && subjectCounts['BDA'] !== undefined ? ` • **${subjectCounts['BDA']}** resource${subjectCounts['BDA'] === 1 ? '' : 's'}` : ''}`,
          inline: true,
        },
        {
          name: '📐 LANA',
          value: `${OFFICIAL_SUBJECTS.LANA}${subjectCounts && subjectCounts['LANA'] !== undefined ? ` • **${subjectCounts['LANA']}** resource${subjectCounts['LANA'] === 1 ? '' : 's'}` : ''}`,
          inline: true,
        },
        {
          name: '💻 ATA',
          value: `${OFFICIAL_SUBJECTS.ATA}${subjectCounts && subjectCounts['ATA'] !== undefined ? ` • **${subjectCounts['ATA']}** resource${subjectCounts['ATA'] === 1 ? '' : 's'}` : ''}`,
          inline: true,
        },
        {
          name: '⚡ FSP',
          value: `${OFFICIAL_SUBJECTS.FSP}${subjectCounts && subjectCounts['FSP'] !== undefined ? ` • **${subjectCounts['FSP']}** resource${subjectCounts['FSP'] === 1 ? '' : 's'}` : ''}`,
          inline: true,
        },
      )
      .setFooter({ text: 'BS IIT Jodhpur • Academic Resource Catalog' })
      .setTimestamp();

    // Row 1: Subject buttons
    const subjRow = new ActionRowBuilder<ButtonBuilder>();
    for (const sub of SEMESTER_1_INITIAL_SUBJECTS) {
      subjRow.addComponents(
        new ButtonBuilder()
          .setCustomId(
            serializeDashboardCustomId({
              action: 'panel_sub',
              subject: sub.code,
              page: 1,
              userId: userId ?? '_',
            }),
          )
          .setLabel(sub.code)
          .setStyle(ButtonStyle.Primary),
      );
    }

    // Row 2: Browse All, Search, and My Submissions
    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'panel_all',
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel('📚 Browse All')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'panel_search',
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel('🔍 Search')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'my_sub',
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel('📝 My Submissions')
        .setStyle(ButtonStyle.Secondary),
    );

    // If in private user session, provide quick return to Student Dashboard
    if (userId && userId !== '_') {
      actionRow.addComponents(
        new ButtonBuilder()
          .setCustomId(`sdash:tab:home:1:${userId}`)
          .setLabel('🎓 Student Dashboard')
          .setStyle(ButtonStyle.Primary),
      );
    }

    return { embed, components: [subjRow, actionRow] };
  }

  /**
   * Renders the /subjects catalog overview embed with a selection menu and Return to Dashboard option.
   */
  renderSubjectsView(
    subjects: Subject[],
    userId?: string,
  ): {
    embed: EmbedBuilder;
    components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 Academic Resource Hub — Subjects')
      .setDescription(
        subjects.length > 0
          ? 'Browse Semester 1 subjects for BS IIT Jodhpur. Select a subject below to explore notes, lecture slides, assignments, and videos.'
          : 'No active subjects found in this server. Contact staff to seed initial subjects.',
      )
      .setColor(0x5865f2)
      .setTimestamp();

    if (subjects.length > 0) {
      for (const sub of subjects) {
        const displayName = getOfficialSubjectName(sub.code) ?? sub.name;
        embed.addFields({
          name: `📌 ${sub.code} — ${displayName}`,
          value: `Semester ${sub.semester}${sub.description ? ` • ${sub.description}` : ''}`,
          inline: true,
        });
      }
    }

    const components: (
      ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>
    )[] = [];
    if (subjects.length > 0) {
      // Row 1: Subject Selection Menu with user tag in customId
      const selectMenuCustomId = serializeDashboardCustomId({
        action: 'sub',
        page: 1,
        userId,
      });

      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(selectMenuCustomId)
        .setPlaceholder('Select a subject to view resources...')
        .addOptions(
          subjects.map((sub) => {
            const displayName = getOfficialSubjectName(sub.code) ?? sub.name;
            return new StringSelectMenuOptionBuilder()
              .setLabel(`${sub.code} (${displayName})`)
              .setDescription(`Semester ${sub.semester} resources`)
              .setValue(sub.code);
          }),
        );

      components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu));

      // Row 2: Direct button to view All Resources
      const allBtnCustomId = serializeDashboardCustomId({
        action: 'reset',
        page: 1,
        userId,
      });

      const searchBtnCustomId = serializeDashboardCustomId({
        action: 'search',
        page: 1,
        userId,
      });

      const homeBtnCustomId = serializeDashboardCustomId({
        action: 'home',
        page: 1,
        userId,
      });

      const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(allBtnCustomId)
          .setLabel('📚 View All Resources')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(searchBtnCustomId)
          .setLabel('🔍 Search')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(homeBtnCustomId)
          .setLabel('🏠 Home')
          .setStyle(ButtonStyle.Secondary),
      );

      components.push(btnRow);
    }

    return { embed, components };
  }

  /**
   * Renders a dedicated Subject Landing Page showcasing the subject's name, description,
   * available categories, and fast entry points into filtered catalogs.
   */
  renderSubjectLandingPage(
    subject: Subject,
    categoryCounts?: Record<string, number>,
    userId?: string,
  ): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const displayName = getOfficialSubjectName(subject.code) ?? subject.name;
    const embed = new EmbedBuilder()
      .setTitle(`📚 ${subject.code} — ${displayName}`)
      .setDescription(
        `${subject.description ? `*${subject.description}*\n\n` : ''}` +
          `**Semester ${subject.semester}** • Course Catalog\n\n` +
          'Select a study material category below to view filtered resources, or browse all materials for this course.',
      )
      .setColor(0x5865f2)
      .setFooter({ text: 'BS IIT Jodhpur • Academic Resource Catalog' })
      .setTimestamp();

    // Add category breakdown fields
    const categoriesForSubject = [
      'Notes',
      'Slides',
      'Assignments',
      'Books',
      'PYQs',
      'Practicals',
      'Videos',
    ];
    for (const cat of categoriesForSubject) {
      const count = categoryCounts?.[cat] ?? 0;
      embed.addFields({
        name: `📁 ${cat}`,
        value: count > 0 ? `**${count}** verified resource${count === 1 ? '' : 's'}` : '*No materials uploaded yet*',
        inline: true,
      });
    }

    // Row 1 & Row 2: Category selection buttons (split 4 + 3 buttons, well below Discord's 5-button-per-row limit)
    const catRow1 = new ActionRowBuilder<ButtonBuilder>();
    const catRow2 = new ActionRowBuilder<ButtonBuilder>();
    for (let i = 0; i < categoriesForSubject.length; i++) {
      const cat = categoriesForSubject[i]!;
      const btn = new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'cat',
            subject: subject.code,
            category: cat,
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel(cat)
        .setStyle(ButtonStyle.Primary);

      if (i < 4) {
        catRow1.addComponents(btn);
      } else {
        catRow2.addComponents(btn);
      }
    }

    // Row 2: Browse all for subject, Search, and Home navigation
    const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'nav',
            subject: subject.code,
            category: undefined,
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel(`📚 All ${subject.code} Resources`)
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'search',
            subject: subject.code,
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel('🔍 Search Course')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(
          serializeDashboardCustomId({
            action: 'home',
            page: 1,
            userId: userId ?? '_',
          }),
        )
        .setLabel('🏠 Home')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embed, components: [catRow1, catRow2, actionRow] };
  }

  /**
   * Renders the private "My Submissions" page for a student.
   * Shows accurate moderation and staging lifecycle statuses:
   * - pending_review: Under moderation
   * - approved: Approved and published
   * - rejected: Rejected by staff
   * - pending_verification: Verification required
   * - upload_failed: Definite upload failure
   * Strictly avoids exposing Google Drive IDs, private links, or internal database tokens.
   */
  renderMySubmissionsPage(
    submissions: StagedSubmission[],
    page: number,
    totalPages: number,
    totalCount: number,
    userId: string,
  ): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📝 My Resource Submissions')
      .setColor(0x5865f2)
      .setFooter({
        text: `Page ${page} of ${Math.max(1, totalPages)} • Total Submissions: ${totalCount}`,
      })
      .setTimestamp();

    if (submissions.length === 0) {
      embed.setDescription(
        'You have not submitted any study resources yet.\n\n' +
          'Contribute lecture notes, slides, or assignments using `/resource-add` with a URL or document attachment!',
      );
      const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            serializeDashboardCustomId({
              action: 'home',
              page: 1,
              userId,
            }),
          )
          .setLabel('🏠 Home')
          .setStyle(ButtonStyle.Secondary),
      );
      return { embed, components: [actionRow] };
    }

    embed.setDescription(
      'Track the status of your uploaded notes and study materials below.\n' +
        'Submissions are reviewed by course staff before publishing to the catalog.',
    );

    for (let i = 0; i < Math.min(5, submissions.length); i++) {
      const sub = submissions[i]!;
      const title = sub.title.length > 60 ? `${sub.title.slice(0, 57)}...` : sub.title;
      const dateStr = sub.createdAt ? sub.createdAt.toISOString().split('T')[0] : 'Unknown';

      let statusBadge = `\`${sub.status}\``;
      if (sub.status === 'pending_review') {
        statusBadge = '⏳ **Pending Staff Review**';
      } else if (sub.status === 'approved') {
        statusBadge = '✅ **Approved & Published**';
      } else if (sub.status === 'rejected') {
        statusBadge = '❌ **Rejected**';
      } else if (sub.status === 'pending_verification') {
        statusBadge = '⚠️ **Verification Required**';
      } else if (sub.status === 'upload_failed') {
        statusBadge = '⚠️ **Upload Failed**';
      }

      embed.addFields({
        name: `${(page - 1) * 5 + i + 1}. [${sub.category}] ${title}`,
        value:
          `• **Status:** ${statusBadge}\n` +
          `• **File:** \`${sub.filename}\`\n` +
          `• **Submitted:** ${dateStr}` +
          (sub.failureReason && sub.status === 'rejected'
            ? `\n• **Feedback:** ${sub.failureReason.slice(0, 150)}`
            : ''),
      });
    }

    const navRow = new ActionRowBuilder<ButtonBuilder>();
    const prevCustomId = serializeDashboardCustomId({
      action: 'my_sub',
      page: Math.max(1, page - 1),
      userId,
    });
    const nextCustomId = serializeDashboardCustomId({
      action: 'my_sub',
      page: page + 1,
      userId,
    });
    const homeCustomId = serializeDashboardCustomId({
      action: 'home',
      page: 1,
      userId,
    });

    navRow.addComponents(
      new ButtonBuilder()
        .setCustomId(prevCustomId)
        .setLabel('◀ Prev')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(nextCustomId)
        .setLabel('Next ▶')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages),
      new ButtonBuilder()
        .setCustomId(homeCustomId)
        .setLabel('🏠 Home')
        .setStyle(ButtonStyle.Secondary),
    );

    return { embed, components: [navRow] };
  }

  /**
   * Renders the comprehensive, interactive Resource Hub Dashboard.
   * Constraints checked:
   * - Max 4 ActionRows (Discord limit is 5)
   * - Max 5 link buttons (Discord limit is 5 per row)
   * - Short custom IDs (<= 100 chars)
   */
  renderDashboardPage(
    result: PaginatedResult<ResourceWithSubject>,
    subjects: Subject[],
    state: {
      subject?: string;
      category?: string;
      page: number;
      userId?: string;
      query?: string;
    },
  ): {
    embed: EmbedBuilder;
    components: (ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>)[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('📚 Academic Resource Hub')
      .setColor(0x5865f2)
      .setFooter({
        text: `Page ${result.page} of ${result.totalPages} • Total: ${result.total} resource${result.total === 1 ? '' : 's'}`,
      })
      .setTimestamp();

    const filterTags: string[] = [];
    if (state.subject) {
      const officialName = getOfficialSubjectName(state.subject);
      filterTags.push(
        officialName && officialName !== state.subject
          ? `Subject: **${state.subject}** (${officialName})`
          : `Subject: **${state.subject}**`,
      );
    } else {
      filterTags.push('Subject: **All**');
    }

    if (state.category) filterTags.push(`Category: **${state.category}**`);
    else filterTags.push('Category: **All**');

    if (state.query) filterTags.push(`Query: "*${state.query}*"`);

    embed.setDescription(`Active Filters: ${filterTags.join(' • ')}`);

    if (result.items.length === 0) {
      embed.addFields({
        name: 'No resources found',
        value:
          'No active resources match your current selection. Try switching subject, choosing "All Categories", or searching with different keywords.',
      });
    } else {
      for (let i = 0; i < result.items.length; i++) {
        const res = result.items[i]!;
        const desc = res.description
          ? `\n${res.description.slice(0, 200)}${res.description.length > 200 ? '...' : ''}`
          : '';
        embed.addFields({
          name: `${i + 1}. [${res.subjectCode}] ${res.title}`,
          value: `📁 **${res.category}** • [🔗 Direct Link](${res.url})${desc}\n\`ID: ${res.id}\``,
        });
      }
    }

    const components: (
      ActionRowBuilder<StringSelectMenuBuilder> | ActionRowBuilder<ButtonBuilder>
    )[] = [];

    // Row 1: Subject Select Menu (switch subject in-place)
    if (subjects.length > 0) {
      const selectMenuCustomId = serializeDashboardCustomId({
        action: 'sub',
        category: state.category,
        page: 1,
        userId: state.userId,
      });

      const options = [
        new StringSelectMenuOptionBuilder()
          .setLabel('All Subjects')
          .setDescription('View resources across all subjects')
          .setValue('ALL')
          .setDefault(!state.subject),
        ...subjects.map((s) => {
          const displayName = getOfficialSubjectName(s.code) ?? s.name;
          return new StringSelectMenuOptionBuilder()
            .setLabel(`${s.code} (${displayName})`)
            .setDescription(`Semester ${s.semester} materials`)
            .setValue(s.code)
            .setDefault(state.subject?.toUpperCase() === s.code.toUpperCase());
        }),
      ];

      const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(selectMenuCustomId)
        .setPlaceholder('Filter by subject...')
        .addOptions(options);

      components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu));
    }

    // Row 2 & Row 3: Category Filter Buttons split cleanly across 2 rows of 4 buttons (Discord max 5 per row)
    const catRow1 = new ActionRowBuilder<ButtonBuilder>();
    const catRow2 = new ActionRowBuilder<ButtonBuilder>();
    const currentCat = state.category?.toLowerCase();

    for (let i = 0; i < RESOURCE_CATEGORIES.length; i++) {
      const cat = RESOURCE_CATEGORIES[i]!;
      const isSelected = (!currentCat && cat === 'All') || currentCat === cat.toLowerCase();
      const customId = serializeDashboardCustomId({
        action: 'cat',
        subject: state.subject,
        category: cat === 'All' ? undefined : cat,
        page: 1,
        userId: state.userId,
      });

      const btn = new ButtonBuilder()
        .setCustomId(customId)
        .setLabel(cat)
        .setStyle(isSelected ? ButtonStyle.Primary : ButtonStyle.Secondary);

      if (i < 4) {
        catRow1.addComponents(btn);
      } else {
        catRow2.addComponents(btn);
      }
    }
    components.push(catRow1, catRow2);

    // Row 3: Link buttons for resources (up to 5 buttons in one row, descriptive labels)
    if (result.items.length > 0) {
      const linkRow = new ActionRowBuilder<ButtonBuilder>();
      for (let i = 0; i < Math.min(5, result.items.length); i++) {
        const res = result.items[i]!;
        // Descriptive label: e.g. "1. [Slides]" or "2. [Notes]"
        const label = `${i + 1}. [${res.category.slice(0, 15)}]`;
        linkRow.addComponents(
          new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(res.url).setLabel(label),
        );
      }
      components.push(linkRow);
    }

    // Row 4: Navigation controls (Previous, Next, Search, Reset / Back to Subjects)
    const navRow = new ActionRowBuilder<ButtonBuilder>();

    const prevCustomId = serializeDashboardCustomId({
      action: 'nav',
      subject: state.subject,
      category: state.category,
      page: Math.max(1, result.page - 1),
      userId: state.userId,
    });

    const nextCustomId = serializeDashboardCustomId({
      action: 'nav',
      subject: state.subject,
      category: state.category,
      page: result.page + 1,
      userId: state.userId,
    });

    const searchCustomId = serializeDashboardCustomId({
      action: 'search',
      subject: state.subject,
      category: state.category,
      page: 1,
      userId: state.userId,
    });

    const subjectsViewCustomId = serializeDashboardCustomId({
      action: 'view_subs',
      page: 1,
      userId: state.userId,
    });

    const homeCustomId = serializeDashboardCustomId({
      action: 'home',
      page: 1,
      userId: state.userId,
    });

    if (state.subject) {
      const subjectLandingCustomId = serializeDashboardCustomId({
        action: 'sub_landing',
        subject: state.subject,
        page: 1,
        userId: state.userId,
      });

      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(prevCustomId)
          .setLabel('◀ Prev')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page <= 1),
        new ButtonBuilder()
          .setCustomId(nextCustomId)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page >= result.totalPages),
        new ButtonBuilder()
          .setCustomId(searchCustomId)
          .setLabel('🔍 Search')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(subjectLandingCustomId)
          .setLabel(`📖 ${state.subject}`)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(homeCustomId)
          .setLabel('🏠 Home')
          .setStyle(ButtonStyle.Secondary),
      );
    } else {
      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(prevCustomId)
          .setLabel('◀ Prev')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page <= 1),
        new ButtonBuilder()
          .setCustomId(nextCustomId)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page >= result.totalPages),
        new ButtonBuilder()
          .setCustomId(searchCustomId)
          .setLabel('🔍 Search')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(subjectsViewCustomId)
          .setLabel('📋 Subjects')
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(homeCustomId)
          .setLabel('🏠 Home')
          .setStyle(ButtonStyle.Secondary),
      );
    }

    components.push(navRow);

    return { embed, components };
  }

  /**
   * Backwards-compatible wrapper for renderResourcesPage used by tests and existing commands.
   */
  renderResourcesPage(
    result: PaginatedResult<ResourceWithSubject>,
    title: string,
    filterMeta?: { subject?: string; category?: string; query?: string; userId?: string },
  ): {
    embed: EmbedBuilder;
    components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[];
  } {
    const embed = new EmbedBuilder()
      .setTitle(title)
      .setColor(0x5865f2)
      .setFooter({
        text: `Page ${result.page} of ${result.totalPages} • Total: ${result.total} resource${result.total === 1 ? '' : 's'}`,
      })
      .setTimestamp();

    const filterTags: string[] = [];
    if (filterMeta?.subject) filterTags.push(`Subject: **${filterMeta.subject}**`);
    if (filterMeta?.category) filterTags.push(`Category: **${filterMeta.category}**`);
    if (filterMeta?.query) filterTags.push(`Query: "*${filterMeta.query}*"`);

    if (filterTags.length > 0) {
      embed.setDescription(`Filters: ${filterTags.join(' • ')}`);
    }

    if (result.items.length === 0) {
      embed.addFields({
        name: 'No resources found',
        value:
          'There are currently no active resources matching your criteria. Check back soon or add one via `/resource-add`!',
      });
      return { embed, components: [] };
    }

    for (let i = 0; i < result.items.length; i++) {
      const res = result.items[i]!;
      const desc = res.description
        ? `\n${res.description.slice(0, 250)}${res.description.length > 250 ? '...' : ''}`
        : '';
      embed.addFields({
        name: `${i + 1}. [${res.subjectCode}] ${res.title}`,
        value: `**Category:** ${res.category} • [🔗 Open Resource](${res.url})${desc}\n\`ID: ${res.id}\``,
      });
    }

    const components: ActionRowBuilder<ButtonBuilder>[] = [];

    // Navigation buttons (Previous / Next)
    if (result.totalPages > 1) {
      const navRow = new ActionRowBuilder<ButtonBuilder>();

      const prevCustomId = serializeDashboardCustomId({
        action: 'nav',
        subject: filterMeta?.subject,
        category: filterMeta?.category,
        page: Math.max(1, result.page - 1),
        userId: filterMeta?.userId,
      });

      const nextCustomId = serializeDashboardCustomId({
        action: 'nav',
        subject: filterMeta?.subject,
        category: filterMeta?.category,
        page: result.page + 1,
        userId: filterMeta?.userId,
      });

      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(prevCustomId)
          .setLabel('◀ Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page <= 1),
        new ButtonBuilder()
          .setCustomId(nextCustomId)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(result.page >= result.totalPages),
      );

      components.push(navRow);
    }

    // Direct link buttons for resources (up to 5 buttons in one ActionRow) with descriptive labels
    const linkRow = new ActionRowBuilder<ButtonBuilder>();
    for (let i = 0; i < Math.min(5, result.items.length); i++) {
      const res = result.items[i]!;
      linkRow.addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setURL(res.url)
          .setLabel(`${i + 1}. [${res.category.slice(0, 15)}]`),
      );
    }
    if (linkRow.components.length > 0) {
      components.push(linkRow);
    }

    return { embed, components };
  }

  /**
   * Renders the staff pending moderation queue page with safe embed fields and compact pagination.
   * - Shows at most 5 items per page.
   * - Never exposes credentials or database error traces.
   * - Compact customId under 100 chars, bound to initiating staff userId.
   */
  renderPendingQueuePage(
    items: ResourceWithSubject[],
    page: number,
    totalPages: number,
    totalCount: number,
    userId?: string,
  ): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('🛡️ Resource Moderation Queue — Pending Submissions')
      .setColor(0xfaa61a)
      .setFooter({
        text: `Page ${page} of ${Math.max(1, totalPages)} • Total Pending: ${totalCount}`,
      })
      .setTimestamp();

    if (items.length === 0) {
      embed.setDescription(
        '✅ **The pending review queue is empty.** All student submissions have been moderated.',
      );
      return { embed, components: [] };
    }

    embed.setDescription(
      'Review pending submissions below. Use `/resource-review approve <resource_id>` or `/resource-review reject <resource_id> <reason>` to moderate.',
    );

    for (let i = 0; i < Math.min(5, items.length); i++) {
      const res = items[i]!;
      const title = res.title.length > 80 ? `${res.title.slice(0, 77)}...` : res.title;
      const desc = res.description
        ? `\n> *${res.description.length > 150 ? `${res.description.slice(0, 147)}...` : res.description}*`
        : '';
      const dateStr = res.createdAt ? res.createdAt.toISOString().split('T')[0] : 'Unknown';

      embed.addFields({
        name: `${i + 1}. [${res.subjectCode}] ${title}`,
        value:
          `**Category:** ${res.category} • **Contributor:** <@${res.contributorId}>\n` +
          `**Submitted:** ${dateStr} • [🔗 Drive Link](${res.url})${desc}\n` +
          `\`ID: ${res.id}\``,
      });
    }

    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (totalPages > 1) {
      const navRow = new ActionRowBuilder<ButtonBuilder>();
      const safeUserId = userId && userId.trim().length > 0 ? userId.trim() : '_';

      // Custom ID format: rhub_rev:q:<page>:<userId> (<= 35 chars, well below Discord's 100-char limit)
      const prevCustomId = `rhub_rev:q:${Math.max(1, page - 1)}:${safeUserId}`;
      const nextCustomId = `rhub_rev:q:${page + 1}:${safeUserId}`;

      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(prevCustomId)
          .setLabel('◀ Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 1),
        new ButtonBuilder()
          .setCustomId(nextCustomId)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= totalPages),
      );

      components.push(navRow);
    }

    return { embed, components };
  }

  /**
   * Renders the staff recovery and reconciliation queue page.
   * - Shows at most 5 items per page.
   * - Never exposes secrets, full tokens, raw database errors or stack traces.
   * - Clearly distinguishes uncertain Drive uploads from confirmed uploads missing catalog links.
   * - Compact customId under 100 chars, bound to initiating staff userId.
   */
  renderRecoveryPage(
    items: StagedSubmission[],
    page: number,
    totalPages: number,
    totalCount: number,
    userId?: string,
  ): {
    embed: EmbedBuilder;
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const embed = new EmbedBuilder()
      .setTitle('🔧 Resource Hub — Recovery & Reconciliation Queue')
      .setColor(0xe67e22)
      .setFooter({
        text: `Page ${page} of ${Math.max(1, totalPages)} • Total Requiring Reconciliation: ${totalCount}`,
      })
      .setTimestamp();

    if (items.length === 0) {
      embed.setDescription(
        '✅ **No submissions currently require recovery or reconciliation.** All uploads and catalog links are synchronized.',
      );
      return { embed, components: [] };
    }

    embed.setDescription(
      'The following submissions experienced timeouts, interrupted uploads, or catalog insertion interruptions.\n' +
        'Inspect individual submissions with `/resource-recover submission_id:<id>` for reconciliation details.',
    );

    for (let i = 0; i < Math.min(5, items.length); i++) {
      const sub = items[i]!;
      const title = sub.title.length > 70 ? `${sub.title.slice(0, 67)}...` : sub.title;
      const dateStr = sub.createdAt ? sub.createdAt.toISOString().split('T')[0] : 'Unknown';

      // Distinguish state condition
      let stateBadge = `\`${sub.status}\``;
      if (sub.status === 'pending_verification') {
        stateBadge = '⚠️ **Pending Verification** *(Interrupted Drive outcome)*';
      } else if (sub.driveFileId && !sub.resourceId) {
        stateBadge = '📦 **Drive Upload Confirmed** *(Missing catalog link)*';
      }

      // Safe Drive link only if validated Drive file ID exists
      const driveInfo = sub.driveFileId
        ? `[🔗 Inspect Drive File](https://drive.google.com/file/d/${encodeURIComponent(sub.driveFileId)}/view)`
        : '*No confirmed Drive file ID*';

      // Sanitize failure reason
      let sanitizedReason = 'None';
      if (sub.failureReason) {
        sanitizedReason = sub.failureReason
          .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
          .replace(/key=[A-Za-z0-9\-._~+/]+/gi, 'key=[REDACTED]');
        if (sanitizedReason.length > 120) {
          sanitizedReason = `${sanitizedReason.slice(0, 117)}...`;
        }
      }

      const catalogStatus = sub.resourceId ? `\`${sub.resourceId}\`` : '*Not created*';

      embed.addFields({
        name: `${i + 1}. [${sub.filename}] ${title}`,
        value:
          `**State:** ${stateBadge}\n` +
          `**Drive File:** ${driveInfo} • **Catalog Resource:** ${catalogStatus}\n` +
          `**Contributor:** <@${sub.contributorId}> • **Date:** ${dateStr}\n` +
          `**Failure Detail:** ${sanitizedReason}\n` +
          `\`Submission ID: ${sub.id}\``,
      });
    }

    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (totalPages > 1) {
      const navRow = new ActionRowBuilder<ButtonBuilder>();
      const safeUserId = userId && userId.trim().length > 0 ? userId.trim() : '_';

      // Compact custom ID format: rhub_rec:q:<page>:<userId> (<= 35 chars, well below Discord's 100-char limit)
      const prevCustomId = `rhub_rec:q:${Math.max(1, page - 1)}:${safeUserId}`;
      const nextCustomId = `rhub_rec:q:${page + 1}:${safeUserId}`;

      navRow.addComponents(
        new ButtonBuilder()
          .setCustomId(prevCustomId)
          .setLabel('◀ Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page <= 1),
        new ButtonBuilder()
          .setCustomId(nextCustomId)
          .setLabel('Next ▶')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(page >= totalPages),
      );

      components.push(navRow);
    }

    return { embed, components };
  }
}
