-- Migration: 010_google_drive_resource_hub.sql
-- Description: Google Drive integration, multi-category support, staff review workflow,
--              daily synchronization tracking, and replacement audit metadata for resources.
--
-- Dependencies:
--   - 001_initial_schema.sql (guilds table)
--   - 002_academic_resource_hub.sql (subjects and resources tables)
--
-- Forward Migration Guarantees:
--   - Non-destructive: Existing resources are preserved with submitter_role='staff',
--     review_status='approved', and sync_status='not_applicable'.
--   - Idempotent: ALTER TABLE statements use ADD COLUMN IF NOT EXISTS; unique constraint
--     addition is wrapped in an idempotent DO $$ block.
--   - Category Backfill: Populates resource_categories using ON CONFLICT DO NOTHING.
--
-- Rollback Limitations & Data-Loss Risks:
--   - Automated rollback is not supported by the runner; manual revert requires:
--       DROP TABLE IF EXISTS resource_categories CASCADE;
--       ALTER TABLE resources
--         DROP COLUMN IF EXISTS drive_file_id,
--         DROP COLUMN IF EXISTS submitter_role,
--         DROP COLUMN IF EXISTS review_status,
--         DROP COLUMN IF EXISTS reviewer_id,
--         DROP COLUMN IF EXISTS reviewed_at,
--         DROP COLUMN IF EXISTS rejection_reason,
--         DROP COLUMN IF EXISTS sync_status,
--         DROP COLUMN IF EXISTS last_synced_at,
--         DROP COLUMN IF EXISTS drive_modified_at,
--         DROP COLUMN IF EXISTS file_size_bytes,
--         DROP COLUMN IF EXISTS mime_type,
--         DROP COLUMN IF EXISTS is_potential_duplicate,
--         DROP COLUMN IF EXISTS duplicate_of_resource_id,
--         DROP COLUMN IF EXISTS replaced_by_resource_id,
--         DROP COLUMN IF EXISTS replacement_status;
--   - Data Loss Warning: Reverting this migration will permanently destroy multi-category
--     mappings, student review moderation history, rejection reasons, and Google Drive file IDs.
--   - Existing core resources (from migration 002) will remain intact.

-- ============================================================================
-- 1. Alter resources table: Unique Constraint, Drive, Review, Sync & Replacement
-- ============================================================================

-- Ensure composite uniqueness on (guild_id, id) for tenant-scoped foreign keys
-- Note: 'id' is already PRIMARY KEY on resources, making (guild_id, id) naturally unique.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'uq_resources_guild_id_id'
  ) THEN
    ALTER TABLE resources
      ADD CONSTRAINT uq_resources_guild_id_id UNIQUE (guild_id, id);
  END IF;
END $$;

-- Add Google Drive file identifier (nullable for manual external URLs, tracked for Drive files)
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS drive_file_id TEXT;

-- Add contributor role / submitter origin ('staff' vs 'student')
-- Staff submissions can publish directly; student submissions await review.
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS submitter_role TEXT NOT NULL DEFAULT 'staff'
  CHECK (submitter_role IN ('staff', 'student'));

-- Add staff review workflow status ('pending', 'approved', 'rejected')
-- Pre-existing rows default to 'approved' to preserve existing catalog availability.
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'approved'
  CHECK (review_status IN ('pending', 'approved', 'rejected'));

-- Add reviewer audit tracking columns
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS reviewer_id TEXT,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

-- Add sync state for daily Google Drive catalog synchronization:
--   'not_applicable': External URL / manual link not managed by Google Drive (default for existing and external rows)
--   'discovered': Newly discovered in Google Drive folder, awaiting catalog intake / metadata assignment
--   'synced': Drive file metadata and link verified and up-to-date
--   'pending_sync': Queued for background upload or metadata refresh
--   'sync_error': Drive API sync failed (e.g., file not found, permission denied)
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS sync_status TEXT NOT NULL DEFAULT 'not_applicable'
  CHECK (sync_status IN ('not_applicable', 'discovered', 'synced', 'pending_sync', 'sync_error')),
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS drive_modified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS mime_type TEXT;

-- Add duplicate review flag (flagged for staff review rather than auto-deleted or merged)
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS is_potential_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS duplicate_of_resource_id UUID REFERENCES resources(id) ON DELETE SET NULL;

-- Add safe replacement metadata: verify new resource before retiring old resource
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS replaced_by_resource_id UUID REFERENCES resources(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS replacement_status TEXT NOT NULL DEFAULT 'none'
  CHECK (replacement_status IN ('none', 'pending_replacement', 'replaced'));

-- ============================================================================
-- 2. Indexes and Constraints on resources table
-- ============================================================================

-- Partial unique index on drive_file_id per guild for active resources.
-- Prevents duplicate records for the same active Google Drive file within a guild tenant,
-- while allowing distinct guilds to reference files and allowing historical deactivated records.
CREATE UNIQUE INDEX IF NOT EXISTS uq_resources_guild_active_drive_file
  ON resources (guild_id, drive_file_id)
  WHERE drive_file_id IS NOT NULL AND is_active = TRUE;

-- Index for staff review workflow queue
CREATE INDEX IF NOT EXISTS idx_resources_guild_review_status
  ON resources (guild_id, review_status, created_at DESC)
  WHERE is_active = TRUE;

-- Index for Drive synchronization queries
CREATE INDEX IF NOT EXISTS idx_resources_guild_sync_status
  ON resources (guild_id, sync_status, last_synced_at)
  WHERE sync_status <> 'not_applicable';

-- Index for potential duplicate review queue
CREATE INDEX IF NOT EXISTS idx_resources_guild_duplicates
  ON resources (guild_id, is_potential_duplicate)
  WHERE is_active = TRUE AND is_potential_duplicate = TRUE;

-- Partial index covering active, approved, published resources for student browsing queries
CREATE INDEX IF NOT EXISTS idx_resources_guild_student_published
  ON resources (guild_id, subject_id, created_at DESC)
  WHERE is_active = TRUE AND is_published = TRUE AND review_status = 'approved';

-- ============================================================================
-- 3. Normalized Multi-Category Support (resource_categories table)
-- ============================================================================

CREATE TABLE IF NOT EXISTS resource_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id UUID NOT NULL,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  -- Tenant-scoped composite foreign key: guarantees resource and category belong to identical guild
  CONSTRAINT fk_resource_categories_resource_guild FOREIGN KEY (guild_id, resource_id)
    REFERENCES resources(guild_id, id) ON DELETE CASCADE,

  -- Prevent duplicate category entries per resource
  CONSTRAINT uq_resource_categories_resource_category UNIQUE (resource_id, category)
);

CREATE INDEX IF NOT EXISTS idx_resource_categories_lookup
  ON resource_categories (guild_id, category);

CREATE INDEX IF NOT EXISTS idx_resource_categories_resource
  ON resource_categories (resource_id);

-- Idempotent backfill: populate primary category of existing resources into resource_categories
INSERT INTO resource_categories (resource_id, guild_id, category, created_at)
SELECT id, guild_id, category, created_at
FROM resources
ON CONFLICT (resource_id, category) DO NOTHING;
