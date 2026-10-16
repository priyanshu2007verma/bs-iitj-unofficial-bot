import type pg from 'pg';
import { getDatabasePool } from '../../database/pool.js';
import {
  StagedSubmission,
  SubmissionLifecycleState,
  isValidSubmissionTransition,
} from '../types.js';

export interface RawResourceSubmissionRow {
  id: string;
  idempotency_key: string;
  guild_id: string;
  contributor_id: string;
  subject_id: string;
  title: string;
  description: string | null;
  category: string;
  categories: string[];
  filename: string;
  mime_type: string;
  file_size_bytes: string | number;
  content_sha256: string;
  status: string;
  drive_file_id: string | null;
  resource_id: string | null;
  is_staff_verified: boolean;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export function mapResourceSubmissionRow(row: RawResourceSubmissionRow): StagedSubmission {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    guildId: row.guild_id,
    contributorId: row.contributor_id,
    subjectId: row.subject_id,
    title: row.title,
    description: row.description,
    category: row.category,
    categories: Array.isArray(row.categories) ? row.categories : [row.category],
    filename: row.filename,
    mimeType: row.mime_type,
    fileSizeBytes: Number(row.file_size_bytes),
    contentSha256: row.content_sha256,
    status: row.status as SubmissionLifecycleState,
    driveFileId: row.drive_file_id ?? null,
    resourceId: row.resource_id ?? null,
    isStaffVerified: Boolean(row.is_staff_verified),
    failureReason: row.failure_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface CreateSubmissionIntentParams {
  id?: string;
  idempotencyKey: string;
  guildId: string;
  contributorId: string;
  subjectId: string;
  title: string;
  description?: string | null;
  category: string;
  categories?: string[];
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  contentSha256: string;
  isStaffVerified: boolean;
}

export class ResourceSubmissionRepository {
  private readonly pool: pg.Pool;

  constructor(pool: pg.Pool = getDatabasePool()) {
    this.pool = pool;
  }

  /**
   * Persists submission intent in 'pending_upload' before any external Google Drive upload begins.
   * If a submission already exists for the given (guild_id, idempotency_key), the existing
   * record is returned without inserting a duplicate.
   */
  async createSubmissionIntent(params: CreateSubmissionIntentParams): Promise<{
    submission: StagedSubmission;
    created: boolean;
  }> {
    const categories = Array.from(
      new Set([params.category, ...(params.categories ?? [])].map((c) => c.trim()).filter(Boolean)),
    );

    const query = `
      INSERT INTO resource_submissions (
        id,
        idempotency_key,
        guild_id,
        contributor_id,
        subject_id,
        title,
        description,
        category,
        categories,
        filename,
        mime_type,
        file_size_bytes,
        content_sha256,
        status,
        is_staff_verified,
        created_at,
        updated_at
      )
      VALUES (
        COALESCE($1, gen_random_uuid()),
        $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'pending_upload', $14, NOW(), NOW()
      )
      ON CONFLICT (guild_id, idempotency_key) DO UPDATE
        SET updated_at = resource_submissions.updated_at
      RETURNING
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at,
        (xmax = 0) AS was_inserted;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow & { was_inserted: boolean }>(query, [
      params.id ?? null,
      params.idempotencyKey,
      params.guildId,
      params.contributorId,
      params.subjectId,
      params.title,
      params.description ?? null,
      params.category,
      categories,
      params.filename,
      params.mimeType,
      params.fileSizeBytes,
      params.contentSha256,
      params.isStaffVerified,
    ]);

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to create or retrieve submission intent');
    }

    return {
      submission: mapResourceSubmissionRow(row),
      created: Boolean(row.was_inserted),
    };
  }

  /**
   * Retrieves a submission by guild and idempotency key.
   */
  async getByIdempotencyKey(
    guildId: string,
    idempotencyKey: string,
  ): Promise<StagedSubmission | null> {
    const query = `
      SELECT
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at
      FROM resource_submissions
      WHERE guild_id = $1 AND idempotency_key = $2;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [guildId, idempotencyKey]);
    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Retrieves a submission by ID.
   */
  async getById(guildId: string, submissionId: string): Promise<StagedSubmission | null> {
    const query = `
      SELECT
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at
      FROM resource_submissions
      WHERE guild_id = $1 AND id = $2;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [guildId, submissionId]);
    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Atomically claims an eligible submission for upload transition ('pending_upload' -> 'uploading').
   * Prevents concurrent workers from launching duplicate uploads for the same submission.
   *
   * Stale Lease Recovery:
   * Also permits claiming submissions stuck in 'uploading' whose updated_at is older than
   * staleThresholdSeconds (default: 300s / 5 minutes), allowing automatic recovery from
   * crashes, unhandled errors, or abandoned in-flight uploads.
   */
  async claimForUpload(
    guildId: string,
    submissionId: string,
    staleThresholdSeconds: number = 300,
  ): Promise<StagedSubmission | null> {
    const query = `
      UPDATE resource_submissions
      SET
        status = 'uploading',
        updated_at = NOW()
      WHERE guild_id = $1
        AND id = $2
        AND (
          status = 'pending_upload'
          OR (status = 'uploading' AND updated_at < NOW() - ($3 || ' seconds')::INTERVAL)
        )
      RETURNING
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [
      guildId,
      submissionId,
      staleThresholdSeconds,
    ]);
    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Atomically resets an eligible 'upload_failed' or 'pending_verification' submission to 'pending_upload' for a retry attempt.
   * Safety invariants:
   * - Only resets if status is currently 'upload_failed' or 'pending_verification'.
   * - Does NOT reset if a Drive file was already created (drive_file_id IS NOT NULL) to prevent orphaned files.
   * - Does NOT touch rows in active 'uploading', 'pending_review', or 'approved'.
   * - Clears previous failure_reason and bumps updated_at atomically.
   */
  async resetFailedSubmissionForRetry(
    guildId: string,
    submissionId: string,
  ): Promise<StagedSubmission | null> {
    const query = `
      UPDATE resource_submissions
      SET
        status = 'pending_upload',
        failure_reason = NULL,
        updated_at = NOW()
      WHERE guild_id = $1
        AND id = $2
        AND (status = 'upload_failed' OR status = 'pending_verification')
        AND drive_file_id IS NULL
        AND resource_id IS NULL
      RETURNING
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [guildId, submissionId]);
    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Conditionally updates the lifecycle state of a submission.
   * Enforces valid state transition checks.
   */
  async updateStatus(params: {
    guildId: string;
    submissionId: string;
    fromStatus: SubmissionLifecycleState;
    toStatus: SubmissionLifecycleState;
    driveFileId?: string | null;
    resourceId?: string | null;
    failureReason?: string | null;
  }): Promise<StagedSubmission | null> {
    if (!isValidSubmissionTransition(params.fromStatus, params.toStatus)) {
      throw new Error(
        `Invalid submission transition from "${params.fromStatus}" to "${params.toStatus}"`,
      );
    }

    const query = `
      UPDATE resource_submissions
      SET
        status = $3,
        drive_file_id = COALESCE($4, drive_file_id),
        resource_id = COALESCE($5, resource_id),
        failure_reason = $6,
        updated_at = NOW()
      WHERE guild_id = $1 AND id = $2 AND status = $7
      RETURNING
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [
      params.guildId,
      params.submissionId,
      params.toStatus,
      params.driveFileId ?? null,
      params.resourceId ?? null,
      params.failureReason ?? null,
      params.fromStatus,
    ]);

    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Persists a confirmed Google Drive file ID before resource insertion.
   * Ensures that if the subsequent resource creation fails, the Drive file ID
   * is durably recorded for recovery without uploading again.
   */
  async recordConfirmedUpload(params: {
    guildId: string;
    submissionId: string;
    driveFileId: string;
    nextStatus: 'pending_review' | 'approved';
  }): Promise<StagedSubmission | null> {
    const query = `
      UPDATE resource_submissions
      SET
        status = $3,
        drive_file_id = $4,
        failure_reason = NULL,
        updated_at = NOW()
      WHERE guild_id = $1 AND id = $2 AND status = 'uploading'
      RETURNING
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [
      params.guildId,
      params.submissionId,
      params.nextStatus,
      params.driveFileId,
    ]);

    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Associates the created resource record with the staging submission.
   */
  async linkResourceId(
    guildId: string,
    submissionId: string,
    resourceId: string,
  ): Promise<StagedSubmission | null> {
    const query = `
      UPDATE resource_submissions
      SET
        resource_id = $3,
        updated_at = NOW()
      WHERE guild_id = $1 AND id = $2
      RETURNING
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [
      guildId,
      submissionId,
      resourceId,
    ]);

    const row = res.rows[0];
    return row ? mapResourceSubmissionRow(row) : null;
  }

  /**
   * Lists submissions eligible for recovery (e.g. uncertain outcome, abandoned uploading, or confirmed upload missing resource).
   */
  async listSubmissionsForRecovery(
    guildId: string,
    limit: number = 20,
    staleThresholdSeconds: number = 300,
  ): Promise<StagedSubmission[]> {
    const query = `
      SELECT
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at
      FROM resource_submissions
      WHERE guild_id = $1
        AND (
          status = 'pending_verification'
          OR (status = 'uploading' AND updated_at < NOW() - ($3 || ' seconds')::INTERVAL)
          OR (drive_file_id IS NOT NULL AND resource_id IS NULL AND status IN ('pending_review', 'approved', 'upload_failed'))
        )
      ORDER BY created_at ASC
      LIMIT $2;
    `;

    const res = await this.pool.query<RawResourceSubmissionRow>(query, [
      guildId,
      limit,
      staleThresholdSeconds,
    ]);
    return res.rows.map(mapResourceSubmissionRow);
  }

  /**
   * Retrieves all staged submissions for a specific contributor within a guild.
   * Strictly scopes by guildId and contributorId for privacy and tenant isolation.
   */
  async listSubmissionsByContributor(
    guildId: string,
    contributorId: string,
    limit: number = 10,
    offset: number = 0,
  ): Promise<{ items: StagedSubmission[]; total: number }> {
    const countQuery = `
      SELECT COUNT(*)::int AS total
      FROM resource_submissions
      WHERE guild_id = $1 AND contributor_id = $2;
    `;
    const countRes = await this.pool.query<{ total: number }>(countQuery, [guildId, contributorId]);
    const total = countRes.rows[0]?.total ?? 0;

    const itemsQuery = `
      SELECT
        id, idempotency_key, guild_id, contributor_id, subject_id,
        title, description, category, categories, filename, mime_type,
        file_size_bytes, content_sha256, status, drive_file_id, resource_id,
        is_staff_verified, failure_reason, created_at, updated_at
      FROM resource_submissions
      WHERE guild_id = $1 AND contributor_id = $2
      ORDER BY created_at DESC
      LIMIT $3 OFFSET $4;
    `;
    const itemsRes = await this.pool.query<RawResourceSubmissionRow>(itemsQuery, [
      guildId,
      contributorId,
      limit,
      offset,
    ]);

    return {
      items: itemsRes.rows.map(mapResourceSubmissionRow),
      total,
    };
  }
}
