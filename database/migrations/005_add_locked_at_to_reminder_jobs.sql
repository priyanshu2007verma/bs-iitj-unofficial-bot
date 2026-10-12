-- Migration: 005_add_locked_at_to_reminder_jobs.sql
-- Description: Add locked_at, processed_at, max_attempts, error_message, and channel_message_id to reminder_jobs table

-- 1. Add lock and delivery metadata columns safely with IF NOT EXISTS
ALTER TABLE reminder_jobs
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS error_message TEXT,
  ADD COLUMN IF NOT EXISTS channel_message_id TEXT;

-- 2. Populate new columns from legacy columns if present
UPDATE reminder_jobs
SET channel_message_id = channel_id
WHERE channel_message_id IS NULL AND channel_id IS NOT NULL;

UPDATE reminder_jobs
SET error_message = channel_delivery_error
WHERE error_message IS NULL AND channel_delivery_error IS NOT NULL;

-- 3. Create index for efficient stale lock recovery
CREATE INDEX IF NOT EXISTS idx_reminder_jobs_locked
  ON reminder_jobs (status, locked_at)
  WHERE status = 'processing';
