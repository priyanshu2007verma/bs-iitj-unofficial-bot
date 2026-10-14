-- Migration: 013_moodle_calendar_sync.sql
-- Description: Adds provenance columns to academic_events for Moodle synchronization,
--              creates calendar_sync_logs for audit tracking, and extends guild_config
--              with Moodle calendar feed settings.
--
-- Dependencies:
--   - 001_initial_schema.sql
--   - 003_academic_schedules_and_reminders.sql
--   - 006_align_academic_events_and_occurrences_schema.sql
--   - 012_data_retention_and_job_leases.sql
--
-- Forward Migration Guarantees:
--   - Non-destructive: Uses ADD COLUMN IF NOT EXISTS and CREATE TABLE IF NOT EXISTS.
--   - Null-safe: Existing manual events remain source_type = 'manual' and source_uid = NULL.
--   - Conditional Unique Index: uq_academic_events_guild_source_uid enforces uniqueness only for non-null source_uid.

-- ============================================================================
-- 1. Extend academic_events with Moodle Provenance Columns
-- ============================================================================
ALTER TABLE academic_events
  ADD COLUMN IF NOT EXISTS source_type VARCHAR(32) NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS source_uid VARCHAR(255),
  ADD COLUMN IF NOT EXISTS source_metadata JSONB;

-- Enforce uniqueness of source_uid per guild, while permitting multiple manual events (NULL source_uid)
CREATE UNIQUE INDEX IF NOT EXISTS uq_academic_events_guild_source_uid
  ON academic_events (guild_id, source_uid)
  WHERE source_uid IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_academic_events_guild_source_type
  ON academic_events (guild_id, source_type);

-- ============================================================================
-- 2. Calendar Synchronization Audit Logs Table
-- ============================================================================
CREATE TABLE IF NOT EXISTS calendar_sync_logs (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  source_type VARCHAR(32) NOT NULL,
  sync_mode VARCHAR(32) NOT NULL,
  is_full_snapshot BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  events_parsed INT NOT NULL DEFAULT 0,
  events_created INT NOT NULL DEFAULT 0,
  events_updated INT NOT NULL DEFAULT 0,
  events_unchanged INT NOT NULL DEFAULT 0,
  events_cancelled INT NOT NULL DEFAULT 0,
  events_rejected INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL,
  error_message TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_calendar_sync_logs_guild_created
  ON calendar_sync_logs (guild_id, created_at DESC);

-- ============================================================================
-- 3. Extend guild_config with Moodle Sync Settings
-- ============================================================================
ALTER TABLE guild_config
  ADD COLUMN IF NOT EXISTS moodle_calendar_feed_url TEXT,
  ADD COLUMN IF NOT EXISTS moodle_sync_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS moodle_last_sync_at TIMESTAMPTZ;
