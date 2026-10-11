-- Migration: 004_reliability_and_delivery_hardening.sql
-- Description: Add retry backoff, channel retry tracking, and cancellation status to reminder_jobs and dm_deliveries

-- 1. Ensure channel delivery metadata is rich and distinct from job status
ALTER TABLE reminder_jobs
  ADD COLUMN IF NOT EXISTS channel_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS channel_last_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS retry_after TIMESTAMPTZ;

-- 2. Ensure delivery status enum check in reminder_jobs accommodates 'delivered', 'failed', 'skipped', 'pending', and 'cancelled'
-- If constraint existed, relax or expand to allow cancelled and delivered
DO $$
BEGIN
  ALTER TABLE reminder_jobs DROP CONSTRAINT IF EXISTS reminder_jobs_channel_delivery_status_check;
  ALTER TABLE reminder_jobs ADD CONSTRAINT reminder_jobs_channel_delivery_status_check
    CHECK (channel_delivery_status IN ('pending', 'delivered', 'sent', 'failed', 'skipped', 'cancelled'));
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- 3. Ensure reminder_dm_deliveries accommodates 'delivered', 'sent', 'failed', 'opted_out', 'skipped', 'cancelled'
DO $$
BEGIN
  ALTER TABLE reminder_dm_deliveries DROP CONSTRAINT IF EXISTS reminder_dm_deliveries_status_check;
  ALTER TABLE reminder_dm_deliveries ADD CONSTRAINT reminder_dm_deliveries_status_check
    CHECK (status IN ('pending', 'delivered', 'sent', 'failed', 'opted_out', 'skipped', 'cancelled'));
EXCEPTION
  WHEN OTHERS THEN NULL;
END $$;

-- 4. Index for retry claiming with backoff
CREATE INDEX IF NOT EXISTS idx_reminder_jobs_retry_claim 
  ON reminder_jobs (status, scheduled_for, retry_after)
  WHERE status IN ('pending', 'processing');
