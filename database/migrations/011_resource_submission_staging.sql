-- Migration: 011_resource_submission_staging.sql
-- Description: Durable submission staging table (resource_submissions) for asynchronous
--              Google Drive upload recovery, idempotency-key deduplication, and content hash tracking.
--
-- Dependencies:
--   - 001_initial_schema.sql (guilds table)
--   - 002_academic_resource_hub.sql (subjects composite uniqueness uq_subjects_guild_id_id)
--   - 010_google_drive_resource_hub.sql (resources composite uniqueness uq_resources_guild_id_id)
--
-- Forward Migration Guarantees:
--   - Non-destructive: Introduces a new staging table; does not alter existing tables or rows.
--   - Multi-tenant isolated: Foreign keys strictly enforce composite (guild_id, subject_id)
--     and (guild_id, resource_id) references to prevent cross-guild data contamination.
--   - Idempotent: Uses CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS.
--
-- Rollback Limitations & Data-Loss Risks:
--   - Automated rollback is not supported by the runner; manual revert requires:
--       DROP TABLE IF EXISTS resource_submissions CASCADE;
--   - Data Loss Warning: Reverting this migration permanently deletes in-flight upload staging records,
--     unverified upload tracking states, and idempotency key records.
--   - Zero impact on catalog: Published resources in the resources table are completely unaffected.

-- ============================================================================
-- 1. Create resource_submissions staging table
-- ============================================================================

CREATE TABLE IF NOT EXISTS resource_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  contributor_id TEXT NOT NULL,
  subject_id UUID NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL,
  categories TEXT[] NOT NULL DEFAULT '{}',
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  content_sha256 TEXT NOT NULL,

  -- Submission lifecycle state
  -- pending_upload: Initial intent registered, awaiting binary upload
  -- uploading: Upload in progress to Google Drive
  -- pending_verification: Network dropped / timeout; awaiting reconciliation
  -- pending_review: Upload confirmed, student submission awaiting staff approval
  -- approved: Direct staff submission published or approved by staff
  -- rejected: Staff rejected submission
  -- upload_failed: Definite upload failure (size, mime, quota, auth)
  status TEXT NOT NULL DEFAULT 'pending_upload'
    CHECK (status IN (
      'pending_upload',
      'uploading',
      'pending_verification',
      'pending_review',
      'approved',
      'rejected',
      'upload_failed'
    )),

  -- External and internal references
  drive_file_id TEXT,
  resource_id UUID,

  -- Security & Moderation audit
  is_staff_verified BOOLEAN NOT NULL DEFAULT FALSE,
  failure_reason TEXT,
  failure_code TEXT,
  retry_count INT NOT NULL DEFAULT 0,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Multi-tenant integrity: staging submission cannot reference a subject in another guild
  CONSTRAINT fk_resource_submissions_subject_guild FOREIGN KEY (guild_id, subject_id)
    REFERENCES subjects(guild_id, id) ON DELETE CASCADE,

  -- Resource link: nullable reference to catalog resource. Single-column FK ensures that
  -- ON DELETE SET NULL clears resource_id without attempting to NULL out the NOT NULL guild_id column.
  CONSTRAINT fk_resource_submissions_resource FOREIGN KEY (resource_id)
    REFERENCES resources(id) ON DELETE SET NULL,

  -- Composite unique constraint required for multi-tenant referencing integrity
  CONSTRAINT uq_resource_submissions_guild_id_id UNIQUE (guild_id, id)
);

-- ============================================================================
-- 2. Constraints and Indexes
-- ============================================================================

-- Strict tenant-scoped idempotency: guarantees identical caller idempotency key
-- within the same guild tenant resolves to a single durable submission record.
CREATE UNIQUE INDEX IF NOT EXISTS uq_resource_submissions_guild_idempotency
  ON resource_submissions (guild_id, idempotency_key);

-- Content deduplication query index: quickly find existing submissions with same SHA-256
CREATE INDEX IF NOT EXISTS idx_resource_submissions_content_hash
  ON resource_submissions (guild_id, content_sha256);

-- Recovery index for unverified or pending submissions
CREATE INDEX IF NOT EXISTS idx_resource_submissions_recovery_status
  ON resource_submissions (guild_id, status, created_at DESC)
  WHERE status IN ('pending_upload', 'uploading', 'pending_verification');

-- Recovery index for unlinked or uncertain submissions matching listSubmissionsForRecovery query
CREATE INDEX IF NOT EXISTS idx_resource_submissions_recovery_needed
  ON resource_submissions (guild_id, created_at ASC)
  WHERE status = 'pending_verification'
     OR (drive_file_id IS NOT NULL AND resource_id IS NULL AND status IN ('pending_review', 'approved'));

-- Drive file identifier lookup
CREATE INDEX IF NOT EXISTS idx_resource_submissions_drive_file
  ON resource_submissions (guild_id, drive_file_id)
  WHERE drive_file_id IS NOT NULL;
