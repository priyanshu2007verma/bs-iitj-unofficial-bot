-- Migration: 014_academic_notifications_and_edits.sql
-- Description: Adds subject-to-role mappings, manual edit provenance on academic_events,
--              scheduled_for on announcements, and academic_audit_logs table.
--
-- Dependencies:
--   - 001_initial_schema.sql
--   - 002_academic_resource_hub.sql
--   - 003_academic_schedules_and_reminders.sql
--   - 006_align_academic_events_and_occurrences_schema.sql
--   - 007_general_announcements.sql
--   - 008_announcement_dispatch_leases.sql
--   - 013_moodle_calendar_sync.sql
--
-- Forward Migration Guarantees:
--   - Non-destructive: Uses ADD COLUMN IF NOT EXISTS and CREATE TABLE IF NOT EXISTS.
--   - Null-safe: Existing rows remain default/null without requiring backfill.
--   - Supabase Free Tier compatible: Minimal storage footprint.

-- ============================================================================
-- 1. Subject-to-Role Mapping for Moodle Events & Default Role Mentions
-- ============================================================================
ALTER TABLE subjects
  ADD COLUMN IF NOT EXISTS default_role_id TEXT;

-- ============================================================================
-- 2. Provenance Tracking & Manual Edit Protection on Academic Events
-- ============================================================================
ALTER TABLE academic_events
  ADD COLUMN IF NOT EXISTS is_manually_edited BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS manually_edited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS manually_edited_by TEXT;

CREATE INDEX IF NOT EXISTS idx_academic_events_manually_edited
  ON academic_events (guild_id, is_manually_edited)
  WHERE is_manually_edited = TRUE;

-- ============================================================================
-- 3. Scheduled Announcement Dispatching (for Future Openings)
-- ============================================================================
ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_announcements_queued_scheduled
  ON announcements (status, scheduled_for)
  WHERE status = 'queued';

-- ============================================================================
-- 4. Audit Trail for Staff Schedule & Announcement Mutations
-- ============================================================================
CREATE TABLE IF NOT EXISTS academic_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  entity_type VARCHAR(32) NOT NULL,
  entity_id UUID NOT NULL,
  action VARCHAR(32) NOT NULL,
  actor_id TEXT NOT NULL,
  changes JSONB NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_academic_audit_logs_lookup
  ON academic_audit_logs (guild_id, entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_academic_audit_logs_guild_created
  ON academic_audit_logs (guild_id, created_at DESC);

-- ============================================================================
-- 5. Outbox for Durable Schedule Correction Notices
-- ============================================================================
CREATE TABLE IF NOT EXISTS schedule_correction_outbox (
  id BIGSERIAL PRIMARY KEY,
  guild_id TEXT NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES academic_events(id) ON DELETE CASCADE,
  occurrence_id UUID NOT NULL,
  action VARCHAR(32) NOT NULL, -- 'rescheduled' | 'cancelled'
  target_channel_id TEXT NOT NULL,
  target_role_id TEXT,
  notice_title TEXT NOT NULL,
  notice_content TEXT NOT NULL,
  embed_data JSONB NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  discord_message_id TEXT,
  error_message TEXT,
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_correction_outbox_pending
  ON schedule_correction_outbox (status, created_at)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_correction_outbox_lookup
  ON schedule_correction_outbox (guild_id, occurrence_id, action);
