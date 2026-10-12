-- Migration: 009_add_target_role_id_to_academic_events.sql
-- Description: Add optional target_role_id column to academic_events for role mentions in class and test reminders

ALTER TABLE academic_events
  ADD COLUMN IF NOT EXISTS target_role_id TEXT;

CREATE INDEX IF NOT EXISTS idx_academic_events_target_role
  ON academic_events (guild_id, target_role_id)
  WHERE target_role_id IS NOT NULL;
