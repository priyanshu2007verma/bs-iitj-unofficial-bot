-- Migration: 008_announcement_dispatch_leases.sql
-- Description: Add distributed worker ownership fencing and lease expiry to announcements table

-- 1. Add fenced lease metadata columns safely with IF NOT EXISTS
ALTER TABLE announcements
  ADD COLUMN IF NOT EXISTS locked_by TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

-- 2. Partial index for efficient atomic claiming and stale lease recovery
CREATE INDEX IF NOT EXISTS idx_announcements_processing_lease
  ON announcements (status, lease_expires_at)
  WHERE status = 'processing';
